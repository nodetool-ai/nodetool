#include "Session.h"
#include "JsonSave.h"
#include "NativeGameJsonCodec.h"
#include "VisualHierarchy3D.h"
#include "boundary/RuntimeJsonCodec.h"
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
EM_JS(int, nativeGameEntropy, (unsigned char *destination, int length), {
  if (!globalThis.crypto || !globalThis.crypto.getRandomValues) {
    return 0;
  }
  try {
    globalThis.crypto.getRandomValues(HEAPU8.subarray(destination, destination + length));
    return 1;
  } catch (_) {
    return 0;
  }
});
#endif
#include "assets/PreparedAssets.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <functional>
#include <limits>
#include <random>
#include <set>
#include <string_view>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <variant>

namespace nodetool::game {
namespace {
constexpr const char *Build =
    "native-cpp-1-jolt5.3.0-layer32-luau0.748-snapshot1-camera1-presentation1";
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
  const auto r = multiply(multiply(q, {p[0], p[1], p[2], 0}), {-q[0], -q[1], -q[2], q[3]});
  return {r[0], r[1], r[2]};
}

const std::string &entityIdOf(const RuntimeEntity &entity) {
  return std::visit([](const auto &e) -> const std::string & { return e.authored.id; }, entity);
}

const std::optional<std::string> &entityParentIdOf(const RuntimeEntity &entity) {
  return std::visit(
      [](const auto &e) -> const std::optional<std::string> & { return e.authored.parentId; },
      entity);
}

const std::vector<schema::NativeGameBehavior> &entityBehaviorsOf(const RuntimeEntity &entity) {
  return std::visit(
      [](const auto &e) -> const std::vector<schema::NativeGameBehavior> & {
        return e.authored.behaviors;
      },
      entity);
}

void setEntitySpawnTick(RuntimeEntity &entity, std::uint64_t tick) {
  std::visit([tick](auto &e) { e.spawnTick = tick; }, entity);
}

std::string behaviorKey(std::string_view entityId, std::string_view behaviorId) {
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

ScriptValuePtr buildRuntimeEventValue(const schema::NativeGameEvent &ev,
                                      const ScriptValuePtr &emitDataValue) {
  if (const auto *op = std::get_if<schema::OpaqueJson>(&ev)) {
    return ScriptValue::fromJsonString(op->raw);
  }
  ScriptObject obj;
  if (const auto *c = std::get_if<schema::NativeGameEventOption0>(&ev)) {
    if (!c->omittedFields_.test(schema::NativeGameEventOption0::kOmitted_a)) {
      obj.emplace("a", ScriptValue{c->a});
    }
    if (!c->omittedFields_.test(schema::NativeGameEventOption0::kOmitted_b)) {
      obj.emplace("b", ScriptValue{c->b});
    }
    if (c->normalX.has_value()) {
      obj.emplace("normalX", ScriptValue{*c->normalX});
    }
    if (c->normalY.has_value()) {
      obj.emplace("normalY", ScriptValue{*c->normalY});
    }
    if (!c->omittedFields_.test(schema::NativeGameEventOption0::kOmitted_phase)) {
      obj.emplace("phase", ScriptValue{std::string(schema::toJsonString(c->phase))});
    }
    if (!c->omittedFields_.test(schema::NativeGameEventOption0::kOmitted_sensor)) {
      obj.emplace("sensor", ScriptValue{c->sensor});
    }
  } else if (const auto *e = std::get_if<schema::NativeGameEventOption1>(&ev)) {
    if (emitDataValue) {
      obj.emplace("data", *emitDataValue);
    } else if (e->data.has_value()) {
      auto parsed = ScriptValue::fromJsonString(e->data->raw);
      obj.emplace("data", *parsed);
    }
    if (e->entityId.has_value()) {
      obj.emplace("entityId", ScriptValue{*e->entityId});
    }
    if (!e->omittedFields_.test(schema::NativeGameEventOption1::kOmitted_kind)) {
      obj.emplace("kind", ScriptValue{e->kind});
    }
    if (!e->omittedFields_.test(schema::NativeGameEventOption1::kOmitted_name)) {
      obj.emplace("name", ScriptValue{e->name});
    }
  } else if (const auto *col = std::get_if<schema::NativeGameEventOption2>(&ev)) {
    if (!col->omittedFields_.test(schema::NativeGameEventOption2::kOmitted_entityId)) {
      obj.emplace("entityId", ScriptValue{col->entityId});
    }
    if (!col->omittedFields_.test(schema::NativeGameEventOption2::kOmitted_kind)) {
      obj.emplace("kind", ScriptValue{col->kind});
    }
  } else if (const auto *se = std::get_if<schema::NativeGameEventOption3>(&ev)) {
    if (!se->omittedFields_.test(schema::NativeGameEventOption3::kOmitted_kind)) {
      obj.emplace("kind", ScriptValue{se->kind});
    }
    if (!se->omittedFields_.test(schema::NativeGameEventOption3::kOmitted_sceneId)) {
      obj.emplace("sceneId", ScriptValue{se->sceneId});
    }
  }
  return std::make_shared<const ScriptValue>(std::move(obj));
}

std::shared_ptr<const std::map<std::string, std::map<std::string, ScriptValuePtr>>>
buildAuthoredBehaviorProps(std::span<const schema::NativeGameBehavior> behaviors) {
  bool anyProps = false;
  for (const auto &b : behaviors) {
    if (!b.props.empty()) {
      anyProps = true;
      break;
    }
  }
  if (!anyProps) {
    return nullptr;
  }
  auto result = std::make_shared<std::map<std::string, std::map<std::string, ScriptValuePtr>>>();
  for (const auto &b : behaviors) {
    if (b.props.empty()) {
      continue;
    }
    auto &propMap = (*result)[b.id];
    for (const auto &[k, v] : b.props) {
      propMap.emplace(k, ScriptValue::fromJsonString(v.raw));
    }
  }
  return result;
}

void canonicalNumbers(Json &value) {
  if (value.is_number_float()) {
    const auto number = value.get<double>();
    if (number == 0) {
      value = 0;
    } else if (std::floor(number) == number && std::abs(number) <= 9007199254740991.) {
      value = static_cast<std::int64_t>(number);
    }
  } else if (value.is_structured()) {
    for (auto &child : value) {
      canonicalNumbers(child);
    }
  }
}

std::string authenticate(const std::array<std::uint8_t, 32> &key, const Json &data) {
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
    outer.push_back(static_cast<std::uint8_t>(std::stoul(hash.substr(i, 2), nullptr, 16)));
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
  if (contact.a <= contact.b) {
    return {contact.a, contact.b, contact.sensor};
  }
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

std::span<const schema::NativeGameBehavior>
authoredBehaviorsOf(const ImmutableAuthoredRef &ref) noexcept {
  if (const auto *a3d = ref.as3D()) {
    return a3d->behaviors;
  }
  if (const auto *a2d = ref.as2D()) {
    return a2d->behaviors;
  }
  return {};
}

const std::optional<schema::NativeGamePlayerSpawn> &
authoredPlayerSpawnOf(const ImmutableAuthoredRef &ref) noexcept {
  static const std::optional<schema::NativeGamePlayerSpawn> kEmpty;
  if (const auto *a3d = ref.as3D()) {
    return a3d->playerSpawn;
  }
  if (const auto *a2d = ref.as2D()) {
    return a2d->playerSpawn;
  }
  return kEmpty;
}

const std::optional<schema::NativeGameReplication> &
authoredReplicationOf(const ImmutableAuthoredRef &ref) noexcept {
  static const std::optional<schema::NativeGameReplication> kEmpty;
  if (const auto *a3d = ref.as3D()) {
    return a3d->replication;
  }
  if (const auto *a2d = ref.as2D()) {
    return a2d->replication;
  }
  return kEmpty;
}

bool findHudWidgetExists(const std::vector<schema::NativeGameHudWidget> &hud,
                         std::string_view widgetId) noexcept {
  for (const auto &w : hud) {
    if (const auto *t = std::get_if<schema::NativeGameHudWidgetText>(&w)) {
      if (t->id == widgetId) {
        return true;
      }
    } else if (const auto *b = std::get_if<schema::NativeGameHudWidgetButton>(&w)) {
      if (b->id == widgetId) {
        return true;
      }
    }
  }
  return false;
}

void applyUiOverridesToFrame3D(schema::NativeGameUiFrame &uiFrame,
                               const std::map<std::string, UiWidgetOverride> &overrides) {
  if (overrides.empty()) {
    return;
  }
  for (auto &node : uiFrame.nodes) {
    std::visit(
        [&](auto &n) {
          using T = std::decay_t<decltype(n)>;
          if constexpr (std::is_same_v<T, schema::NativeGameUiTreeNodesItemPanel>) {
            if (const auto ovIt = overrides.find(n.id); ovIt != overrides.end()) {
              if (ovIt->second.visible.has_value()) {
                n.visible = *ovIt->second.visible;
              }
            }
          } else if constexpr (std::is_same_v<T, schema::NativeGameUiTreeNodesItemText>) {
            if (const auto ovIt = overrides.find(n.id); ovIt != overrides.end()) {
              const auto &ov = ovIt->second;
              if (ov.text.has_value()) {
                n.text = *ov.text;
                n.omittedFields_.reset(schema::NativeGameUiTreeNodesItemText::kOmitted_text);
              }
              if (ov.visible.has_value()) {
                n.visible = *ov.visible;
              }
            }
          } else if constexpr (std::is_same_v<T, schema::NativeGameUiTreeNodesItemBar>) {
            if (const auto ovIt = overrides.find(n.id); ovIt != overrides.end()) {
              const auto &ov = ovIt->second;
              if (ov.value.has_value()) {
                n.value = *ov.value;
              }
              if (ov.max.has_value()) {
                n.max = *ov.max;
              }
              if (ov.visible.has_value()) {
                n.visible = *ov.visible;
              }
            }
          }
        },
        node);
  }
}

void applyUiOverridesToHud(std::vector<schema::NativeGameHudWidget> &hud,
                           const std::map<std::string, UiWidgetOverride> &overrides) {
  if (overrides.empty() || hud.empty()) {
    return;
  }
  std::vector<schema::NativeGameHudWidget> filtered;
  filtered.reserve(hud.size());
  for (auto &widget : hud) {
    bool keep = true;
    if (auto *t = std::get_if<schema::NativeGameHudWidgetText>(&widget)) {
      if (const auto ovIt = overrides.find(t->id); ovIt != overrides.end()) {
        if (ovIt->second.visible.has_value() && !*ovIt->second.visible) {
          keep = false;
        }
        if (ovIt->second.text.has_value()) {
          t->text = *ovIt->second.text;
          t->omittedFields_.reset(schema::NativeGameHudWidgetText::kOmitted_text);
        }
      }
    } else if (auto *b = std::get_if<schema::NativeGameHudWidgetButton>(&widget)) {
      if (const auto ovIt = overrides.find(b->id); ovIt != overrides.end()) {
        if (ovIt->second.visible.has_value() && !*ovIt->second.visible) {
          keep = false;
        }
        if (ovIt->second.text.has_value()) {
          b->text = *ovIt->second.text;
          b->omittedFields_.reset(schema::NativeGameHudWidgetButton::kOmitted_text);
        }
      }
    }
    if (keep) {
      filtered.push_back(std::move(widget));
    }
  }
  hud = std::move(filtered);
}

void applyLookDeltaToYawPitch(std::pair<double, double> &yawPitch,
                              const schema::NativeGame2dVector &look,
                              const schema::NativeGameFirstPersonCamera &fp) noexcept {
  const double yaw = yawPitch.first - look.x * fp.sensitivity;
  yawPitch.first = std::remainder(yaw, 2.0 * std::acos(-1.0));
  yawPitch.second =
      std::clamp(yawPitch.second - look.y * fp.sensitivity, fp.minPitch, fp.maxPitch);
}

struct MutSetVisual3D {
  entt::entity entity = entt::null;
  Quat rotation{0.0, 0.0, 0.0, 1.0};
};
struct MutPlayAnimation2D {
  entt::entity entity = entt::null;
  std::string clip;
  std::uint64_t tick = 0;
};
struct MutSetVisual2D {
  entt::entity entity = entt::null;
  schema::NativeGame2dVisualOverride patch;
};
struct MutHealth {
  entt::entity entity = entt::null;
  double delta = 0.0;
};
using StagedEntityMutation =
    std::variant<MutSetVisual3D, MutPlayAnimation2D, MutSetVisual2D, MutHealth>;

struct TaggedCommand {
  std::string sourceEntityId;
  ScriptCommandVariant command;
  ScriptValuePtr emitDataValue;
};

void appendScriptResultCommands(std::vector<TaggedCommand> &dst, const std::string &entityId,
                                ScriptResult &result, std::size_t *totalCount,
                                std::size_t limit = 4096) {
  std::size_t emitCursor = 0;
  for (std::size_t i = 0; i < result.commands.size(); ++i) {
    ScriptValuePtr emitData;
    if (emitCursor < result.emitDataValues.size() && result.emitDataValues[emitCursor].first == i) {
      emitData = std::move(result.emitDataValues[emitCursor].second);
      ++emitCursor;
    }
    dst.push_back(TaggedCommand{entityId, std::move(result.commands[i]), std::move(emitData)});
    if (totalCount) {
      if (++(*totalCount) > limit) {
        throw Error("resource_limit", "Tick command limit exceeded");
      }
    } else if (dst.size() > limit) {
      throw Error("resource_limit", "Tick command limit exceeded");
    }
  }
}

bool isTransitionCommand(const ScriptCommandVariant &command) {
  return std::visit(
      [](const auto &dimCmd) {
        return std::holds_alternative<schema::NativeGameScriptCommandTransition>(dimCmd);
      },
      command);
}

std::optional<std::string_view> findUiWidgetKind(const schema::NativeGame3dDocument &doc,
                                                 std::string_view widgetId) noexcept {
  if (!doc.ui.has_value()) {
    return std::nullopt;
  }
  for (const auto &node : doc.ui->nodes) {
    if (const auto *p = std::get_if<schema::NativeGameUiTreeNodesItemPanel>(&node)) {
      if (p->id == widgetId) {
        return std::string_view{"panel"};
      }
    } else if (const auto *t = std::get_if<schema::NativeGameUiTreeNodesItemText>(&node)) {
      if (t->id == widgetId) {
        return std::string_view{"text"};
      }
    } else if (const auto *b = std::get_if<schema::NativeGameUiTreeNodesItemBar>(&node)) {
      if (b->id == widgetId) {
        return std::string_view{"bar"};
      }
    }
  }
  return std::nullopt;
}

bool sceneExistsInDocument(const schema::NativeGameDocument &doc,
                           std::string_view targetSceneId) noexcept {
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return std::any_of(doc3d->scenes.begin(), doc3d->scenes.end(),
                       [&](const auto &s) { return s.id == targetSceneId; });
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return std::any_of(doc2d->scenes.begin(), doc2d->scenes.end(),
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
  if (!contact.phase.empty()) {
    out["phase"] = contact.phase;
  }
  if (contact.normalX.has_value()) {
    out["normalX"] = *contact.normalX;
  }
  if (contact.normalY.has_value()) {
    out["normalY"] = *contact.normalY;
  }
  if (contact.normal.has_value()) {
    out["normal"] = Json::array({(*contact.normal)[0], (*contact.normal)[1], (*contact.normal)[2]});
  }
  return out;
}

schema::NativeFrame2DQueryResultsItem toFrameQueryResult(const SpatialQueryResult &q) {
  schema::NativeFrame2DQueryResultsItem out;
  out.queryId = q.queryId;
  out.ownerId = q.ownerId;
  out.hit = q.hit;
  out.entityId = q.entityId;
  out.fraction = q.fraction;
  if (q.position.has_value()) {
    if (const auto *v3 = std::get_if<Vec3>(&*q.position)) {
      out.position = *v3;
    } else if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&*q.position)) {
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
  if (patch.frame.has_value()) {
    target.frame = patch.frame;
  }
  if (patch.tint.has_value()) {
    target.tint = patch.tint;
  }
  if (patch.opacity.has_value()) {
    target.opacity = patch.opacity;
  }
  if (patch.flipX.has_value()) {
    target.flipX = patch.flipX;
  }
  if (patch.rotation.has_value()) {
    target.rotation = patch.rotation;
  }
  if (patch.scaleX.has_value()) {
    target.scaleX = patch.scaleX;
  }
  if (patch.scaleY.has_value()) {
    target.scaleY = patch.scaleY;
  }
}

void mergeUiWidgetOverride(UiWidgetOverride &target, const UiWidgetOverride &patch) {
  if (patch.text.has_value()) {
    target.text = patch.text;
  }
  if (patch.value.has_value()) {
    target.value = patch.value;
  }
  if (patch.max.has_value()) {
    target.max = patch.max;
  }
  if (patch.visible.has_value()) {
    target.visible = patch.visible;
  }
}

bool validBoundedDouble(double value) noexcept {
  return std::isfinite(value) && std::abs(value) <= 1000000.0;
}

void validateTypedInput(const TickInput &input, bool is2D) {
  if (input.move.has_value()) {
    bool valid = false;
    if (is2D) {
      if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&*input.move)) {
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
                  is2D ? "2D input.move must be an {x,y} object with finite bounded numbers"
                       : "3D input.move must be a three-number tuple with finite bounded numbers",
                  "input.move");
    }
  }
  if (input.look.has_value()) {
    if (!validBoundedDouble(input.look->x) || !validBoundedDouble(input.look->y)) {
      throw Error("validation_error", "input.look must contain finite bounded numbers",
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

void applyHealthDelta(SceneRegistry &registry, entt::entity entity, double delta) {
  auto &raw = registry.raw();
  auto *gp = raw.try_get<schema::NativeGameGameplay>(entity);
  if (!gp) {
    schema::NativeGameGameplay created;
    created.omittedFields_.set();
    gp = &raw.emplace<schema::NativeGameGameplay>(entity, std::move(created));
    registry.markPoolsDirty();
  }
  const double cur =
      gp->omittedFields_.test(schema::NativeGameGameplay::kOmitted_health) ? 100.0 : gp->health;
  gp->health = std::clamp(cur + delta, 0.0, 1'000'000.0);
  gp->omittedFields_.reset(schema::NativeGameGameplay::kOmitted_health);
}

void restoreBehaviorsFromMaps(SceneRegistry &registry,
                              const std::map<std::string, schema::OpaqueJson> &states,
                              const std::map<std::string, std::vector<TimerEntry>> &timers,
                              const std::map<std::string, bool> &started) {
  auto &raw = registry.raw();
  std::unordered_set<std::string> matchedKeys;
  for (auto [entity, identity, ref] : raw.view<IdentityComponent, ImmutableAuthoredRef>().each()) {
    for (const auto &b : authoredBehaviorsOf(ref)) {
      const auto key = behaviorKey(identity.id, b.id);
      const auto stIt = states.find(key);
      const auto tmIt = timers.find(key);
      const auto startedIt = started.find(key);
      if (stIt != states.end() || tmIt != timers.end() || startedIt != started.end()) {
        auto &brc = raw.get_or_emplace<BehaviorRuntimeComponent>(entity);
        auto &inst = brc.behaviors[b.id];
        if (stIt != states.end()) {
          inst.state = stIt->second;
          inst.stateValue = stIt->second.isEmptyObject()
                                ? ScriptValue::emptyObjectPtr()
                                : ScriptValue::fromJsonString(stIt->second.raw);
          inst.opaqueStateSynced = true;
        }
        if (tmIt != timers.end()) {
          inst.timers = tmIt->second;
        }
        if (startedIt != started.end()) {
          inst.started = startedIt->second;
        }
        matchedKeys.insert(key);
      }
    }
  }
  auto applyUnmatched = [&](const std::string &key, auto &&assign) {
    if (matchedKeys.contains(key)) {
      return;
    }
    std::size_t pos = key.find('/');
    while (pos != std::string::npos) {
      const std::string_view prefix(key.data(), pos);
      const entt::entity entity = registry.findById(prefix);
      if (entity != entt::null) {
        const std::string bid(key.data() + pos + 1, key.size() - pos - 1);
        auto &brc = raw.get_or_emplace<BehaviorRuntimeComponent>(entity);
        assign(brc.behaviors[bid]);
        return;
      }
      pos = key.find('/', pos + 1);
    }
  };
  for (const auto &[k, v] : states) {
    applyUnmatched(k, [&](BehaviorInstanceRuntime &inst) {
      inst.state = v;
      inst.stateValue =
          v.isEmptyObject() ? ScriptValue::emptyObjectPtr() : ScriptValue::fromJsonString(v.raw);
      inst.opaqueStateSynced = true;
    });
  }
  for (const auto &[k, v] : timers) {
    applyUnmatched(k, [&](BehaviorInstanceRuntime &inst) { inst.timers = v; });
  }
  for (const auto &[k, v] : started) {
    applyUnmatched(k, [&](BehaviorInstanceRuntime &inst) { inst.started = v; });
  }
}

void eraseMusicById(std::vector<schema::NativePresentationEvent> &music, std::string_view id) {
  music.erase(std::remove_if(music.begin(), music.end(),
                             [&](const schema::NativePresentationEvent &m) {
                               if (const auto *p =
                                       std::get_if<schema::NativePresentationEventOption1>(&m)) {
                                 return p->id == id;
                               }
                               return false;
                             }),
              music.end());
}
} // namespace

std::string_view Session::buildIdentity() noexcept { return Build; }

Session::RuntimeEvent Session::makeRuntimeEvent(schema::NativeGameEvent ev,
                                                ScriptValuePtr emitDataValue) {
  if (!emitDataValue) {
    if (const auto *em = std::get_if<schema::NativeGameEventOption1>(&ev)) {
      if (em->data.has_value()) {
        emitDataValue = ScriptValue::fromJsonString(em->data->raw);
      }
    }
  }
  ScriptValuePtr value = buildRuntimeEventValue(ev, emitDataValue);
  return RuntimeEvent{std::move(ev), std::move(value), std::move(emitDataValue)};
}

schema::NativeGameEvent Session::materializeNativeEvent(const RuntimeEvent &re) {
  if (re.emitDataValue) {
    if (const auto *em = std::get_if<schema::NativeGameEventOption1>(&re.event)) {
      if (!em->data.has_value()) {
        auto copy = *em;
        copy.data = schema::OpaqueJson{re.emitDataValue->toJsonString()};
        return copy;
      }
    }
  }
  return re.event;
}

std::vector<schema::NativeGameEvent>
Session::materializeNativeEvents(const std::vector<RuntimeEvent> &events) {
  std::vector<schema::NativeGameEvent> out;
  out.reserve(events.size());
  for (const auto &re : events) {
    out.push_back(materializeNativeEvent(re));
  }
  return out;
}

int Session::compareRuntimeEvent(const RuntimeEvent &a, const RuntimeEvent &b) noexcept {
  if (a.value == b.value) {
    return 0;
  }
  if (!a.value) {
    return -1;
  }
  if (!b.value) {
    return 1;
  }
  return ScriptValue::compareCanonical(*a.value, *b.value);
}

Session::Session(Json document, std::uint32_t seed)
    : Session(schema::fromJson_NativeGameDocument(validateDocument(std::move(document))), seed) {}

Session::Session(schema::NativeGameDocument document, std::uint32_t seed)
    : typedDocument_(std::move(document)), registry_(SceneDimension::Dim3D), rng_(seed),
      seed_(seed), snapshotKey_{} {
#ifdef __EMSCRIPTEN__
  if (!nativeGameEntropy(snapshotKey_.data(), static_cast<int>(snapshotKey_.size()))) {
    throw Error("unavailable_capability", "Secure snapshot entropy is unavailable");
  }
#else
  std::random_device random;
  for (auto &value : snapshotKey_) {
    value = static_cast<std::uint8_t>(random());
  }
#endif
  is2D_ = std::holds_alternative<schema::NativeGame2dDocument>(typedDocument_);
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&typedDocument_)) {
    if (!sceneExistsInDocument(typedDocument_, doc3d->initialSceneId)) {
      throw Error("validation_error", "Initial scene does not exist", "/initialSceneId");
    }
    if (doc3d->camera.has_value()) {
      if (const auto *fp = std::get_if<schema::NativeGameFirstPersonCamera>(&*doc3d->camera)) {
        firstPersonCamera_ = *fp;
        cameraYawPitch_ = std::pair<double, double>{fp->yaw, fp->pitch};
      }
    }
    for (const auto &s : doc3d->scripts) {
      const ScriptLanguage lang = scriptLanguageFromSchema(s.language);
      const ValidatedProgram program = scripts_.validateSource(s.source, s.id, lang);
      anyScriptHasLateUpdate_ = anyScriptHasLateUpdate_ || program.hasOnLateUpdate;
      sources_[s.id] = ScriptSource{s.source, digest(s.source), lang, program};
    }
    openScene(doc3d->initialSceneId);
    particlePresentation_ = std::make_unique<ParticlePresentation3D>(seed_);
    const auto initialFrame = baseFrameTyped();
    particlePresentation_->stepTyped(std::get<schema::NativeFrame3D>(initialFrame), {});
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&typedDocument_)) {
    if (!sceneExistsInDocument(typedDocument_, doc2d->initialSceneId)) {
      throw Error("validation_error", "Initial scene does not exist", "/initialSceneId");
    }
    for (const auto &s : doc2d->scripts) {
      const ScriptLanguage lang = scriptLanguageFromSchema(s.language);
      const ValidatedProgram program = scripts_.validateSource(s.source, s.id, lang);
      anyScriptHasLateUpdate_ = anyScriptHasLateUpdate_ || program.hasOnLateUpdate;
      sources_[s.id] = ScriptSource{s.source, digest(s.source), lang, program};
    }
    openScene(doc2d->initialSceneId);
  } else {
    throw Error("validation_error", "Unsupported document dimension");
  }
}

void Session::requireRecoverable() const {
  if (irrecoverable_) {
    throw Error("session_faulted", "Session recovery failed; create a new session");
  }
}

void Session::createSpatialWorld(bool installAuthoredJoints) {
  const auto view = ensureEntityView();
  if (!is2D_) {
    const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDocument_);
    Vec3 gravity3d = doc3d.gravity.value_or(Vec3{0.0, -9.81, 0.0});
    std::span<const schema::NativeGameJoint3D> sceneJoints{};
    for (const auto &scene : doc3d.scenes) {
      if (scene.id == sceneId_) {
        if (scene.gravity.has_value()) {
          gravity3d = *scene.gravity;
        }
        if (installAuthoredJoints && scene.joints.has_value()) {
          sceneJoints = *scene.joints;
        }
        break;
      }
    }
    std::span<const schema::NativeGamePhysicsMaterial> materials{};
    if (doc3d.physicsMaterials.has_value()) {
      materials = *doc3d.physicsMaterials;
    }
    physics_ = makeSpatialWorldTyped(view, false, {0.0, -9.81}, 60.0, gravity3d, materials,
                                     sceneJoints);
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
  physics_ = makeSpatialWorldTyped(view, true, gravity, 60.0);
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

void Session::insertEntitiesIntoRegistry(std::span<const RuntimeEntity> entities) {
  auto &raw = registry_.raw();
  std::vector<std::pair<entt::entity, std::string>> pendingParents;
  for (std::size_t i = 0; i < entities.size(); ++i) {
    const auto &item = entities[i];
    if (const auto *e3d = std::get_if<RuntimeEntity3D>(&item)) {
      const auto &a = e3d->authored;
      const entt::entity e = registry_.createEntity(a.id, a.name);
      const auto orderIt = authoredOrderSeed_.find(a.id);
      const std::size_t authoredOrder = orderIt != authoredOrderSeed_.end()
                                            ? orderIt->second
                                            : std::numeric_limits<std::size_t>::max();
      raw.emplace<AuthoredOrderComponent>(e, AuthoredOrderComponent{authoredOrder});
      // Shared immutable authored payload for O(1) rollback clones.
      auto authoredPtr = std::make_shared<schema::NativeGameEntity>(a);
      raw.emplace<ImmutableAuthoredRef>(e, ImmutableAuthoredRef{std::move(authoredPtr), i});
      raw.emplace<LifecycleMetaComponent>(
          e, LifecycleMetaComponent{e3d->spawnTick, e3d->runtimeAge, false});
      raw.emplace<schema::NativeGameTransform>(e, a.transform);
      if (a.body.has_value()) {
        raw.emplace<schema::NativeGameBody>(e, *a.body);
      }
      if (a.collider.has_value()) {
        raw.emplace<schema::NativeGameCollider>(e, *a.collider);
      }
      if (a.character.has_value()) {
        raw.emplace<schema::NativeGameCharacter>(e, *a.character);
      }
      if (a.gameplay.has_value()) {
        raw.emplace<schema::NativeGameGameplay>(e, *a.gameplay);
      }
      if (a.visual.has_value()) {
        raw.emplace<schema::NativeGameVisual>(e, *a.visual);
      }
      if (a.camera3d.has_value()) {
        raw.emplace<schema::NativeGameCamera3D>(e, *a.camera3d);
      }
      if (a.animator3d.has_value()) {
        raw.emplace<schema::NativeGameAnimator3D>(e, *a.animator3d);
      }
      if (a.light3d.has_value()) {
        raw.emplace<schema::NativeGameLight3D>(e, *a.light3d);
      }
      if (a.decal3d.has_value()) {
        raw.emplace<schema::NativeGameDecal3D>(e, *a.decal3d);
      }
      if (a.particles.has_value()) {
        raw.emplace<schema::NativeGameParticles>(e, *a.particles);
      }
      if (e3d->velocity.has_value() || e3d->grounded.has_value()) {
        raw.emplace<PhysicsState3D>(e, PhysicsState3D{e3d->velocity, e3d->grounded});
      }
      if (e3d->angularVelocity.has_value()) {
        angularVelocities_[a.id] = *e3d->angularVelocity;
      }
      if (e3d->visualOverride.has_value()) {
        raw.emplace<VisualOverride3D>(e, VisualOverride3D{*e3d->visualOverride});
      }
      if (!a.behaviors.empty()) {
        auto &brc = raw.emplace<BehaviorRuntimeComponent>(e);
        brc.authoredBehaviorProps = buildAuthoredBehaviorProps(a.behaviors);
      }
      if (a.parentId.has_value() && !a.parentId->empty()) {
        pendingParents.emplace_back(e, *a.parentId);
      }
    } else if (const auto *e2d = std::get_if<RuntimeEntity2D>(&item)) {
      const auto &a = e2d->authored;
      const entt::entity e = registry_.createEntity(a.id, a.name);
      const auto orderIt = authoredOrderSeed_.find(a.id);
      const std::size_t authoredOrder = orderIt != authoredOrderSeed_.end()
                                            ? orderIt->second
                                            : std::numeric_limits<std::size_t>::max();
      raw.emplace<AuthoredOrderComponent>(e, AuthoredOrderComponent{authoredOrder});
      // Shared immutable authored payload for O(1) rollback clones.
      auto authoredPtr = std::make_shared<schema::NativeGame2dEntity>(a);
      raw.emplace<ImmutableAuthoredRef>(e, ImmutableAuthoredRef{std::move(authoredPtr), i});
      raw.emplace<LifecycleMetaComponent>(
          e, LifecycleMetaComponent{e2d->spawnTick, e2d->runtimeAge, false});
      raw.emplace<schema::NativeGame2dTransform>(e, a.transform);
      if (a.body2d.has_value()) {
        raw.emplace<schema::NativeGame2dEntityBody2d>(e, *a.body2d);
      }
      if (a.collider2d.has_value()) {
        raw.emplace<schema::NativeGame2dEntityCollider2d>(e, *a.collider2d);
      }
      if (a.tilemap.has_value()) {
        raw.emplace<schema::NativeGame2dEntityTilemap>(e, *a.tilemap);
      }
      if (a.gameplay.has_value()) {
        raw.emplace<schema::NativeGameGameplay>(e, *a.gameplay);
      }
      if (a.sprite.has_value()) {
        raw.emplace<schema::NativeGame2dEntitySprite>(e, *a.sprite);
      }
      if (a.animator.has_value()) {
        raw.emplace<schema::NativeGame2dEntityAnimator>(e, *a.animator);
      }
      if (a.camera2d.has_value()) {
        raw.emplace<schema::NativeGame2dEntityCamera2d>(e, *a.camera2d);
      }
      if (a.light2d.has_value()) {
        raw.emplace<schema::NativeGame2dEntityLight2d>(e, *a.light2d);
      }
      if (e2d->velocity.has_value() || e2d->touching.has_value()) {
        raw.emplace<PhysicsState2D>(e, PhysicsState2D{e2d->velocity, e2d->touching,
                                                      e2d->touching.has_value()
                                                          ? std::optional<bool>{e2d->touching->down}
                                                          : std::nullopt});
      }
      if (e2d->visualOverride.has_value()) {
        raw.emplace<VisualOverride2D>(e, VisualOverride2D{*e2d->visualOverride});
      }
      if (e2d->animation.has_value()) {
        raw.emplace<ActiveClip2D>(e, ActiveClip2D{*e2d->animation, e2d->animationTick.value_or(0)});
      }
      if (!a.behaviors.empty()) {
        auto &brc = raw.emplace<BehaviorRuntimeComponent>(e);
        brc.authoredBehaviorProps = buildAuthoredBehaviorProps(a.behaviors);
      }
      if (a.parentId.has_value() && !a.parentId->empty()) {
        pendingParents.emplace_back(e, *a.parentId);
      }
    }
  }
  for (const auto &[child, parentId] : pendingParents) {
    const entt::entity parent = registry_.findById(parentId);
    if (parent != entt::null) {
      registry_.setParent(child, parent);
    }
  }
  entityViewDirty_ = true;
}

RuntimeEntity3D Session::materializeEntity3D(entt::entity entity) const {
  const auto &raw = registry_.raw();
  const auto &ref = raw.get<ImmutableAuthoredRef>(entity);
  const auto &meta = raw.get<LifecycleMetaComponent>(entity);
  RuntimeEntity3D out;
  out.authored = *ref.as3D();
  out.authored.transform = raw.get<schema::NativeGameTransform>(entity);
  if (meta.transformWritten) {
    out.authored.omittedFields_.reset(schema::NativeGameEntity::kOmitted_transform);
  }
  if (const auto *gp = raw.try_get<schema::NativeGameGameplay>(entity)) {
    out.authored.gameplay = *gp;
  } else {
    out.authored.gameplay.reset();
  }
  out.spawnTick = meta.spawnTick;
  out.runtimeAge = meta.runtimeAge;
  if (const auto *ps = raw.try_get<PhysicsState3D>(entity)) {
    out.velocity = ps->velocity;
    out.grounded = ps->grounded;
  }
  if (!angularVelocities_.empty()) {
    if (const auto avIt = angularVelocities_.find(out.authored.id);
        avIt != angularVelocities_.end()) {
      out.angularVelocity = avIt->second;
    }
  }
  if (const auto *vo = raw.try_get<VisualOverride3D>(entity)) {
    out.visualOverride = vo->value;
  }
  if (!entityOwners_.empty()) {
    if (const auto ownIt = entityOwners_.find(out.authored.id); ownIt != entityOwners_.end()) {
      out.ownerPlayerId = ownIt->second;
    }
  }
  return out;
}

RuntimeEntity2D Session::materializeEntity2D(entt::entity entity) const {
  const auto &raw = registry_.raw();
  const auto &ref = raw.get<ImmutableAuthoredRef>(entity);
  const auto &meta = raw.get<LifecycleMetaComponent>(entity);
  RuntimeEntity2D out;
  out.authored = *ref.as2D();
  out.authored.transform = raw.get<schema::NativeGame2dTransform>(entity);
  if (meta.transformWritten) {
    out.authored.omittedFields_.reset(schema::NativeGame2dEntity::kOmitted_transform);
  }
  if (const auto *gp = raw.try_get<schema::NativeGameGameplay>(entity)) {
    out.authored.gameplay = *gp;
  } else {
    out.authored.gameplay.reset();
  }
  out.spawnTick = meta.spawnTick;
  out.runtimeAge = meta.runtimeAge;
  if (const auto *ps = raw.try_get<PhysicsState2D>(entity)) {
    out.velocity = ps->velocity;
    out.touching = ps->touching;
  }
  if (const auto *vo = raw.try_get<VisualOverride2D>(entity)) {
    out.visualOverride = vo->value;
  }
  if (const auto *ac = raw.try_get<ActiveClip2D>(entity)) {
    out.animation = ac->clip;
    out.animationTick = ac->animationTick;
  }
  if (!entityOwners_.empty()) {
    if (const auto ownIt = entityOwners_.find(out.authored.id); ownIt != entityOwners_.end()) {
      out.ownerPlayerId = ownIt->second;
    }
  }
  return out;
}

RuntimeEntity Session::materializeEntity(entt::entity entity) const {
  if (is2D_) {
    return materializeEntity2D(entity);
  }
  return materializeEntity3D(entity);
}

std::vector<RuntimeEntity> Session::materializeAllEntities(bool includePendingDestroy) const {
  std::vector<RuntimeEntity> result;
  result.reserve(registry_.liveCount());
  const auto &raw = registry_.raw();
  if (includePendingDestroy) {
    for (const entt::entity entity : raw.view<IdentityComponent>()) {
      result.push_back(materializeEntity(entity));
    }
  } else {
    for (const entt::entity entity :
         raw.view<IdentityComponent>(entt::exclude<PendingDestroyTag>)) {
      result.push_back(materializeEntity(entity));
    }
  }
  if (registry_.poolsDirty()) {
    std::sort(result.begin(), result.end(), [](const RuntimeEntity &a, const RuntimeEntity &b) {
      return entityIdOf(a) < entityIdOf(b);
    });
  }
  return result;
}

std::span<const RuntimeEntity> Session::ensureEntityView() const {
  if (!entityViewDirty_) {
    return entityView_;
  }
  entityView_.clear();
  entityView_.reserve(registry_.liveCount());
  const auto &raw = registry_.raw();
  for (const entt::entity entity : raw.view<IdentityComponent>(entt::exclude<PendingDestroyTag>)) {
    entityView_.push_back(materializeEntity(entity));
  }
  if (registry_.poolsDirty()) {
    std::sort(entityView_.begin(), entityView_.end(),
              [](const RuntimeEntity &a, const RuntimeEntity &b) {
                return entityIdOf(a) < entityIdOf(b);
              });
  }
  entityViewDirty_ = false;
  return entityView_;
}

void Session::openScene(const std::string &id) {
  sceneId_ = id;
  uiOverrides_.clear();
  angularVelocities_.clear();
  auto resolved = resolvePrefabsTyped(typedDocument_, id);
  cacheAuthoredOrder(id, resolved);
  registry_ = SceneRegistry(is2D_ ? SceneDimension::Dim2D : SceneDimension::Dim3D);
  insertEntitiesIntoRegistry(resolved);
  registry_.syncPoolOrder();
  for (const auto &e : resolved) {
    usedIds_.insert(entityIdOf(e));
  }
  entityViewDirty_ = true;
  createSpatialWorld();
  contacts_.clear();
  queries_.clear();
  removed_.clear();
}

std::optional<schema::NativeGameMultiplayerConfig> Session::multiplayerConfig() const noexcept {
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&typedDocument_)) {
    return doc3d->multiplayer;
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&typedDocument_)) {
    return doc2d->multiplayer;
  }
  return std::nullopt;
}

std::uint32_t Session::maxPlayersLimit() const noexcept {
  if (const auto mp = multiplayerConfig(); mp.has_value()) {
    return static_cast<std::uint32_t>(std::clamp<std::int64_t>(mp->maxPlayers, 1, 16));
  }
  return 4;
}

std::uint64_t Session::reconnectGraceTicks() const noexcept {
  double seconds = 30.0;
  if (const auto mp = multiplayerConfig(); mp.has_value()) {
    seconds = std::clamp(mp->reconnectGraceSeconds, 0.0, 300.0);
  }
  if (seconds <= 0.0) {
    return 0;
  }
  return static_cast<std::uint64_t>(std::llround(seconds * 60.0));
}

std::optional<std::string> Session::findEntityCamera3D(entt::entity root) const {
  if (is2D_ || !registry_.isValid(root)) {
    return std::nullopt;
  }
  const auto &raw = registry_.raw();
  if (raw.all_of<schema::NativeGameCamera3D>(root)) {
    return std::string(registry_.idOf(root));
  }
  std::vector<std::string> childCamIds;
  for (const entt::entity child : registry_.childrenOf(root)) {
    if (registry_.isValid(child) && raw.all_of<schema::NativeGameCamera3D>(child)) {
      childCamIds.emplace_back(registry_.idOf(child));
    }
  }
  if (childCamIds.empty()) {
    return std::nullopt;
  }
  std::sort(childCamIds.begin(), childCamIds.end());
  return childCamIds.front();
}

void Session::rebindRosterForCurrentScene() {
  entityOwners_.clear();
  struct SpawnCandidate {
    std::string entityId;
    std::string team;
  };
  std::map<std::uint32_t, SpawnCandidate> spawnBySlot;
  std::vector<std::string> playerModeEntities;
  const auto &raw = registry_.raw();
  for (auto [entity, identity, ref] :
       raw.view<IdentityComponent, ImmutableAuthoredRef>(entt::exclude<PendingDestroyTag>).each()) {
    (void)entity;
    const auto &spawn = authoredPlayerSpawnOf(ref);
    if (spawn.has_value() && spawn->slot >= 0) {
      const auto slot = static_cast<std::uint32_t>(spawn->slot);
      spawnBySlot.try_emplace(slot,
                              SpawnCandidate{identity.id, spawn->team.value_or(std::string{})});
    } else if (!spawn.has_value()) {
      const auto &rep = authoredReplicationOf(ref);
      if (rep.has_value() && rep->ownerMode.has_value() &&
          *rep->ownerMode == schema::NativeGameReplicationOwnerMode::Player) {
        playerModeEntities.push_back(identity.id);
      }
    }
  }
  std::sort(playerModeEntities.begin(), playerModeEntities.end());
  const auto fp = firstPersonCamera_.value_or(schema::NativeGameFirstPersonCamera{});

  // Pass 1: Bind explicitly reserved playerSpawn slots first so fallback
  // assignment can never steal another player's reserved entity.
  for (auto &[pid, entry] : roster_) {
    entry.previousInput = TickInput{};
    entry.missingInputTicks = 0;
    entry.privateUiOverrides.clear();
    entry.controlledEntityId.clear();
    if (const auto sIt = spawnBySlot.find(entry.spawnSlot);
        sIt != spawnBySlot.end() && !entityOwners_.contains(sIt->second.entityId)) {
      entry.controlledEntityId = sIt->second.entityId;
      entry.team = sIt->second.team;
      entityOwners_.emplace(entry.controlledEntityId, pid);
    }
  }

  // Pass 2: Assign remaining unslotted player-owned entities to unbound players
  // and initialize per-viewer camera state.
  for (auto &[pid, entry] : roster_) {
    if (entry.controlledEntityId.empty()) {
      for (const auto &eid : playerModeEntities) {
        if (!entityOwners_.contains(eid)) {
          entry.controlledEntityId = eid;
          entityOwners_.emplace(eid, pid);
          break;
        }
      }
    }
    if (!is2D_) {
      const entt::entity boundEnt = entry.controlledEntityId.empty()
                                        ? entt::null
                                        : registry_.findById(entry.controlledEntityId);
      if (firstPersonCamera_.has_value() || !findEntityCamera3D(boundEnt).has_value()) {
        entry.cameraYawPitch = std::pair<double, double>{fp.yaw, fp.pitch};
      } else {
        entry.cameraYawPitch.reset();
      }
    } else {
      entry.cameraYawPitch.reset();
    }
  }
  entityViewDirty_ = true;
}

PlayerId Session::joinPlayer(std::optional<std::uint32_t> requestedSlot) {
  requireRecoverable();
  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  const std::uint32_t maxPlayers = maxPlayersLimit();
  if (roster_.size() >= maxPlayers) {
    throw Error("room_full", "Match room is full");
  }

  // Collect live scene spawn slots and validate unambiguous slot assignments.
  struct SpawnCandidate {
    std::string entityId;
    std::string team;
  };
  std::map<std::uint32_t, SpawnCandidate> spawnBySlot;
  std::vector<std::string> playerModeEntities;
  const auto &raw = registry_.raw();
  std::vector<entt::entity> liveEntities;
  for (const entt::entity entity :
       raw.view<IdentityComponent, ImmutableAuthoredRef>(entt::exclude<PendingDestroyTag>)) {
    liveEntities.push_back(entity);
  }
  std::sort(liveEntities.begin(), liveEntities.end(),
            [this](entt::entity a, entt::entity b) { return registry_.idOf(a) < registry_.idOf(b); });

  for (const entt::entity entity : liveEntities) {
    const auto &identity = raw.get<IdentityComponent>(entity);
    const auto &ref = raw.get<ImmutableAuthoredRef>(entity);
    const auto &spawn = authoredPlayerSpawnOf(ref);
    if (spawn.has_value()) {
      if (spawn->slot < 0 || spawn->slot >= static_cast<std::int64_t>(maxPlayers)) {
        throw Error("validation_error", "Player spawn slot out of range for multiplayer maxPlayers",
                    "/playerSpawn/slot");
      }
      const auto slot = static_cast<std::uint32_t>(spawn->slot);
      if (!spawnBySlot
               .emplace(slot, SpawnCandidate{identity.id, spawn->team.value_or(std::string{})})
               .second) {
        throw Error("validation_error",
                    "Duplicate playerSpawn slot in scene: " + std::to_string(slot),
                    "/playerSpawn/slot");
      }
    } else {
      const auto &rep = authoredReplicationOf(ref);
      if (rep.has_value() && rep->ownerMode.has_value() &&
          *rep->ownerMode == schema::NativeGameReplicationOwnerMode::Player) {
        playerModeEntities.push_back(identity.id);
      }
    }
  }

  std::set<std::uint32_t> takenSlots;
  for (const auto &[pid, entry] : roster_) {
    (void)pid;
    takenSlots.insert(entry.spawnSlot);
  }

  std::uint32_t assignedSlot = 0;
  if (requestedSlot.has_value()) {
    if (*requestedSlot >= maxPlayers) {
      throw Error("validation_error", "Requested spawn slot out of range", "requestedSlot");
    }
    if (takenSlots.contains(*requestedSlot)) {
      throw Error("conflict", "Requested spawn slot is already taken", "requestedSlot");
    }
    assignedSlot = *requestedSlot;
  } else {
    bool foundSlot = false;
    for (const auto &[slot, candidate] : spawnBySlot) {
      (void)candidate;
      if (!takenSlots.contains(slot)) {
        assignedSlot = slot;
        foundSlot = true;
        break;
      }
    }
    if (!foundSlot) {
      for (std::uint32_t s = 0; s < maxPlayers; ++s) {
        if (!takenSlots.contains(s)) {
          assignedSlot = s;
          foundSlot = true;
          break;
        }
      }
    }
    if (!foundSlot) {
      throw Error("room_full", "Match room is full");
    }
  }

  std::string controlledEntityId;
  std::string team;
  if (const auto sIt = spawnBySlot.find(assignedSlot); sIt != spawnBySlot.end()) {
    if (!entityOwners_.contains(sIt->second.entityId)) {
      controlledEntityId = sIt->second.entityId;
      team = sIt->second.team;
    }
  } else {
    for (const auto &eid : playerModeEntities) {
      if (!entityOwners_.contains(eid)) {
        controlledEntityId = eid;
        break;
      }
    }
  }

  PlayerId pid = nextPlayerId_++;
  if (pid == kNoPlayerId) {
    pid = nextPlayerId_++;
  }
  while (roster_.contains(pid)) {
    pid = nextPlayerId_++;
    if (pid == kNoPlayerId) {
      pid = nextPlayerId_++;
    }
  }

  PlayerRosterEntry entry;
  entry.playerId = pid;
  entry.spawnSlot = assignedSlot;
  entry.controlledEntityId = controlledEntityId;
  entry.team = team;
  entry.previousInput = TickInput{};
  entry.lastProcessedSeq = 0;
  entry.connectionState = PlayerConnectionState::Connected;
  entry.reconnectDeadlineTick = 0;
  entry.missingInputTicks = 0;
  if (!is2D_) {
    const auto fp = firstPersonCamera_.value_or(schema::NativeGameFirstPersonCamera{});
    const entt::entity boundEnt =
        controlledEntityId.empty() ? entt::null : registry_.findById(controlledEntityId);
    if (firstPersonCamera_.has_value() || !findEntityCamera3D(boundEnt).has_value()) {
      entry.cameraYawPitch = std::pair<double, double>{fp.yaw, fp.pitch};
    }
  }
  entry.playerScore = 0.0;

  roster_.emplace(pid, std::move(entry));
  if (!controlledEntityId.empty()) {
    entityOwners_[controlledEntityId] = pid;
    entityViewDirty_ = true;
  }
  pendingPlayerEvents_.push_back(PlayerLifecycleEvent{
      PlayerLifecycleEventKind::Join,
      pid,
      assignedSlot,
      controlledEntityId,
      team,
  });
  return pid;
}

void Session::disconnectPlayer(PlayerId id) {
  requireRecoverable();
  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  const auto it = roster_.find(id);
  if (it == roster_.end()) {
    throw Error("validation_error", "Unknown player id", "playerId");
  }
  auto &entry = it->second;
  entry.previousInput = TickInput{};
  entry.missingInputTicks = 0;
  const std::uint64_t graceTicks = reconnectGraceTicks();
  if (graceTicks == 0) {
    PlayerLifecycleEvent leaveEv{
        PlayerLifecycleEventKind::Leave,
        entry.playerId,
        entry.spawnSlot,
        entry.controlledEntityId,
        entry.team,
    };
    for (auto ownIt = entityOwners_.begin(); ownIt != entityOwners_.end();) {
      if (ownIt->second == id) {
        ownIt = entityOwners_.erase(ownIt);
        entityViewDirty_ = true;
      } else {
        ++ownIt;
      }
    }
    roster_.erase(it);
    pendingPlayerEvents_.push_back(std::move(leaveEv));
    return;
  }
  if (entry.connectionState != PlayerConnectionState::DisconnectedGrace) {
    entry.connectionState = PlayerConnectionState::DisconnectedGrace;
    entry.reconnectDeadlineTick = tick_ + graceTicks;
  }
}

void Session::resumePlayer(PlayerId id) {
  requireRecoverable();
  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  const auto it = roster_.find(id);
  if (it == roster_.end()) {
    throw Error("validation_error", "Unknown or expired player id", "playerId");
  }
  auto &entry = it->second;
  if (entry.connectionState != PlayerConnectionState::DisconnectedGrace) {
    throw Error("validation_error", "Player is not disconnected", "playerId");
  }
  if (tick_ >= entry.reconnectDeadlineTick) {
    throw Error("validation_error", "Player reconnect grace window expired", "playerId");
  }
  entry.connectionState = PlayerConnectionState::Connected;
  entry.reconnectDeadlineTick = 0;
  entry.previousInput = TickInput{};
  entry.missingInputTicks = 0;
  pendingPlayerEvents_.push_back(PlayerLifecycleEvent{
      PlayerLifecycleEventKind::Resume,
      entry.playerId,
      entry.spawnSlot,
      entry.controlledEntityId,
      entry.team,
  });
}

std::vector<PlayerId> Session::expireDisconnectedPlayers() {
  requireRecoverable();
  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  std::vector<PlayerId> expired;
  for (auto it = roster_.begin(); it != roster_.end();) {
    const auto &entry = it->second;
    if (entry.connectionState == PlayerConnectionState::DisconnectedGrace &&
        tick_ >= entry.reconnectDeadlineTick) {
      const PlayerId pid = entry.playerId;
      expired.push_back(pid);
      pendingPlayerEvents_.push_back(PlayerLifecycleEvent{
          PlayerLifecycleEventKind::Leave,
          entry.playerId,
          entry.spawnSlot,
          entry.controlledEntityId,
          entry.team,
      });
      for (auto ownIt = entityOwners_.begin(); ownIt != entityOwners_.end();) {
        if (ownIt->second == pid) {
          ownIt = entityOwners_.erase(ownIt);
          entityViewDirty_ = true;
        } else {
          ++ownIt;
        }
      }
      it = roster_.erase(it);
    } else {
      ++it;
    }
  }
  return expired;
}

std::optional<PlayerId> Session::ownerOfEntity(std::string_view entityId) const noexcept {
  const auto it = entityOwners_.find(entityId);
  if (it == entityOwners_.end() || it->second == kNoPlayerId) {
    return std::nullopt;
  }
  return it->second;
}

ScriptValuePtr Session::behaviorState(std::string_view entityId,
                                      const std::string &behaviorId) const {
  const auto entity = registry_.findById(entityId);
  if (!registry_.isValid(entity)) {
    return {};
  }
  const auto *runtime = registry_.raw().try_get<BehaviorRuntimeComponent>(entity);
  if (!runtime) {
    return {};
  }
  const auto it = runtime->behaviors.find(behaviorId);
  return it == runtime->behaviors.end() ? nullptr : it->second.stateValue;
}

std::optional<Vec3> Session::angularVelocityTyped(std::string_view entityId) const noexcept {
  if (const auto it = angularVelocities_.find(entityId); it != angularVelocities_.end()) {
    return it->second;
  }
  if (!is2D_) {
    const entt::entity entity = registry_.findById(entityId);
    if (registry_.isValid(entity) && !registry_.raw().all_of<PendingDestroyTag>(entity)) {
      if (const auto *body = registry_.raw().try_get<schema::NativeGameBody>(entity);
          body && body->type != schema::NativeGameBodyType::Static &&
          body->angularVelocity.has_value()) {
        return *body->angularVelocity;
      }
    }
  }
  return std::nullopt;
}

void Session::setEntityOwner(const std::string &entityId, PlayerId owner) {
  requireRecoverable();
  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  const entt::entity target = registry_.findById(entityId);
  if (!registry_.isValid(target)) {
    throw Error("validation_error", "Unknown entity id", "entityId");
  }
  if (owner == kNoPlayerId) {
    if (const auto prevIt = entityOwners_.find(entityId); prevIt != entityOwners_.end()) {
      const PlayerId prevOwner = prevIt->second;
      entityOwners_.erase(prevIt);
      if (const auto rIt = roster_.find(prevOwner);
          rIt != roster_.end() && rIt->second.controlledEntityId == entityId) {
        rIt->second.controlledEntityId.clear();
      }
      entityViewDirty_ = true;
    }
    return;
  }
  const auto rIt = roster_.find(owner);
  if (rIt == roster_.end()) {
    throw Error("validation_error", "Unknown player id", "playerId");
  }
  if (const auto prevIt = entityOwners_.find(entityId);
      prevIt != entityOwners_.end() && prevIt->second != owner) {
    if (const auto prevRoster = roster_.find(prevIt->second);
        prevRoster != roster_.end() && prevRoster->second.controlledEntityId == entityId) {
      prevRoster->second.controlledEntityId.clear();
    }
  }
  entityOwners_[entityId] = owner;
  if (rIt->second.controlledEntityId.empty()) {
    rIt->second.controlledEntityId = entityId;
  }
  entityViewDirty_ = true;
}

void Session::setPlayerUiOverride(PlayerId playerId, const std::string &widgetId,
                                  const UiWidgetOverride &patch) {
  requireRecoverable();
  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  const auto rIt = roster_.find(playerId);
  if (rIt == roster_.end()) {
    throw Error("validation_error", "Unknown player id", "playerId");
  }
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&typedDocument_)) {
    const auto widgetKind = findUiWidgetKind(*doc3d, widgetId);
    if (widgetKind.has_value()) {
      if (patch.text.has_value() && *widgetKind != "text") {
        throw Error("command_error", "UI override does not match widget kind", "ui/" + widgetId);
      }
      if ((patch.value.has_value() || patch.max.has_value()) && *widgetKind != "bar") {
        throw Error("command_error", "UI override does not match widget kind", "ui/" + widgetId);
      }
    } else if (!findHudWidgetExists(doc3d->hud, widgetId)) {
      throw Error("command_error", "Unknown UI widget", "ui/" + widgetId);
    }
  } else if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&typedDocument_)) {
    if (!findHudWidgetExists(doc2d->hud, widgetId)) {
      throw Error("command_error", "Unknown UI widget", "ui/" + widgetId);
    }
  }
  if (!patch.empty()) {
    mergeUiWidgetOverride(rIt->second.privateUiOverrides[widgetId], patch);
  }
}

void Session::addPlayerScore(PlayerId playerId, double delta) {
  requireRecoverable();
  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  if (!std::isfinite(delta)) {
    throw Error("validation_error", "Score delta must be finite", "delta");
  }
  const auto rIt = roster_.find(playerId);
  if (rIt == roster_.end()) {
    throw Error("validation_error", "Unknown player id", "playerId");
  }
  rIt->second.playerScore += delta;
}

void Session::setPlayerScore(PlayerId playerId, double score) {
  requireRecoverable();
  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  if (!std::isfinite(score)) {
    throw Error("validation_error", "Score must be finite", "score");
  }
  const auto rIt = roster_.find(playerId);
  if (rIt == roster_.end()) {
    throw Error("validation_error", "Unknown player id", "playerId");
  }
  rIt->second.playerScore = score;
}

ScriptResult Session::invokeTyped(entt::entity entity, const std::string &entityId,
                                  const schema::NativeGameBehavior &behavior,
                                  const TickInput &input, const ScriptWorld &world,
                                  const ScriptLifecycle &lifecycle,
                                  const ResolvedPlayerInvocation *playerContext) {
  const auto source = sources_.find(behavior.scriptId);
  if (source == sources_.end()) {
    throw Error("script_error", "Missing script");
  }
  const bool isLuau = source->second.language == ScriptLanguage::Luau;
  ScriptCall call;
  call.dimension = is2D_ ? "2d" : "3d";
  call.language = std::string(scriptLanguageName(source->second.language));
  call.camera = (playerContext && playerContext->cameraAim.valid) ? playerContext->cameraAim
                                                                  : scriptCamera_;
  call.entityId = entityId;
  call.behaviorId = behavior.id;
  call.scriptId = behavior.scriptId;
  call.source = source->second.source;
  call.sourceDigest = source->second.digest;
  call.tick = tick_;
  call.populateOpaqueState = !isLuau;

  const BehaviorRuntimeComponent *existingBrc =
      (entity != entt::null && registry_.isAlive(entity))
          ? registry_.raw().try_get<BehaviorRuntimeComponent>(entity)
          : nullptr;

  if (isLuau) {
    if (existingBrc) {
      if (const auto it = existingBrc->behaviors.find(behavior.id);
          it != existingBrc->behaviors.end()) {
        if (it->second.stateValue) {
          call.stateValue = it->second.stateValue;
        } else if (it->second.state.isEmptyObject()) {
          call.stateValue = ScriptValue::emptyObjectPtr();
        } else {
          call.stateValue = ScriptValue::fromJsonString(it->second.state.raw);
        }
        call.timers = it->second.timers;
      } else {
        call.stateValue = ScriptValue::emptyObjectPtr();
      }
    } else {
      call.stateValue = ScriptValue::emptyObjectPtr();
    }

    call.hasPropValues = true;
    if (existingBrc && existingBrc->authoredBehaviorProps) {
      if (const auto pIt = existingBrc->authoredBehaviorProps->find(behavior.id);
          pIt != existingBrc->authoredBehaviorProps->end()) {
        call.propValues = pIt->second;
      }
    } else if (!behavior.props.empty()) {
      for (const auto &[k, v] : behavior.props) {
        call.propValues.emplace(k, ScriptValue::fromJsonString(v.raw));
      }
    }

    call.hasEventValues = true;
    for (const auto &re : events_) {
      bool matches = true;
      if (const auto *em = std::get_if<schema::NativeGameEventOption1>(&re.event)) {
        matches = !em->entityId.has_value() || *em->entityId == entityId;
      } else if (const auto *col = std::get_if<schema::NativeGameEventOption2>(&re.event)) {
        matches = col->entityId == entityId;
      } else if (std::holds_alternative<schema::OpaqueJson>(re.event) && re.value &&
                 re.value->isObject()) {
        const auto &obj = std::get<ScriptObject>(re.value->data);
        if (const auto eidIt = obj.find("entityId"); eidIt != obj.end()) {
          matches =
              eidIt->second.isString() && std::get<std::string>(eidIt->second.data) == entityId;
        }
      }
      if (matches) {
        call.eventValues.push_back(re.value);
      }
    }
  } else {
    if (existingBrc) {
      if (const auto it = existingBrc->behaviors.find(behavior.id);
          it != existingBrc->behaviors.end()) {
        call.state = it->second.toOpaqueState();
        call.timers = it->second.timers;
      }
    }
    call.props = behavior.props;
    for (const auto &re : events_) {
      bool matches = true;
      if (const auto *em = std::get_if<schema::NativeGameEventOption1>(&re.event)) {
        matches = !em->entityId.has_value() || *em->entityId == entityId;
      } else if (const auto *col = std::get_if<schema::NativeGameEventOption2>(&re.event)) {
        matches = col->entityId == entityId;
      } else if (const auto *op = std::get_if<schema::OpaqueJson>(&re.event)) {
        const Json parsed = schema::toJson(*op);
        matches = !parsed.contains("entityId") || parsed.at("entityId") == entityId;
      }
      if (matches) {
        call.events.push_back(
            schema::OpaqueJson{schema::toJson(materializeNativeEvent(re)).dump()});
      }
    }
  }

  for (const auto &q : queries_) {
    if (q.ownerId == entityId) {
      call.queryResults.push_back(q);
    }
  }
  call.lifecycle = lifecycle;
  call.rngState = rng_;
  call.input = input;
  if (playerContext) {
    call.hasMultiplayerInput = playerContext->hasMultiplayerInput;
    call.ownerPlayerId = playerContext->ownerPlayerId;
    call.ownerSpawnSlot = playerContext->ownerSpawnSlot;
    call.ownerTeam = playerContext->ownerTeam;
    call.inputJumpEdge = playerContext->jumpEdge;
    call.inputActionEdges = playerContext->actionEdges;
    call.inputJustPressed = playerContext->justPressed;
  }
  call.limits.maxCommands = static_cast<int>(behavior.maxCommands);
  call.limits.maxTickMs = std::max(1, static_cast<int>(std::ceil(behavior.maxTickMs)));
  call.limits.maxStateBytes = static_cast<int>(behavior.maxStateBytes);
  call.limits.maxTimers = static_cast<int>(behavior.maxTimers);

  // Never hold component pointers/references across ScriptHost::invokeTyped.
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
  if (entity != entt::null && registry_.isAlive(entity)) {
    auto &brc = registry_.raw().get_or_emplace<BehaviorRuntimeComponent>(entity);
    auto &inst = brc.behaviors[behavior.id];
    if (isLuau) {
      inst.stateValue = std::move(result.stateValue);
      inst.opaqueStateSynced = false;
    } else {
      inst.state = result.state;
      inst.stateValue.reset();
      inst.opaqueStateSynced = true;
    }
    inst.timers = result.timers;
    inst.started = true;
  }
  rng_ = result.rngState;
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
      bool valid = twoDimensional ? move.is_object() && move.size() == 2 && move.contains("x") &&
                                        move.contains("y") && validNumber(move.at("x")) &&
                                        validNumber(move.at("y"))
                                  : move.is_array() && move.size() == 3 &&
                                        std::all_of(move.begin(), move.end(), validNumber);
      if (!valid) {
        throw Error("validation_error",
                    twoDimensional
                        ? "2D input.move must be an {x,y} object with finite bounded numbers"
                        : "3D input.move must be a three-number tuple with finite bounded numbers",
                    "input.move");
      }
    }
    if (input.contains("jump") && !input.at("jump").is_boolean()) {
      throw Error("validation_error", "input.jump must be boolean", "input.jump");
    }
    if (input.contains("look")) {
      const auto &look = input.at("look");
      if (!look.is_object() || look.size() != 2 || !look.contains("x") || !look.contains("y")) {
        throw Error("validation_error", "input.look must be an {x,y} object", "input.look");
      }
      for (const auto &value : look) {
        if (!value.is_number() || !std::isfinite(value.get<double>()) ||
            std::abs(value.get<double>()) > 1000000.) {
          throw Error("validation_error", "input.look must contain finite bounded numbers",
                      "input.look");
        }
      }
    }
    finiteTree(input);
    if (input.contains("loaded")) {
      validateLoadedSaves(input.at("loaded"));
    }
  }
  const TickInput typedInput = input.empty() ? TickInput{} : boundary::tickInputFromJson(input);
  return schema::toJson(stepTyped(typedInput));
}

schema::NativeFrame Session::stepTyped(const TickInput &input) {
  return stepInternal(&input, nullptr);
}

schema::NativeFrame Session::stepMultiplayerTyped(const MultiplayerTickInput &input) {
  return stepInternal(nullptr, &input);
}

schema::NativeFrame Session::stepInternal(const TickInput *singleInput,
                                          const MultiplayerTickInput *multiInput) {
  requireRecoverable();
  const bool isMultiplayer = multiInput != nullptr;
  const TickInput neutralInput{};
  using Clock = std::chrono::steady_clock;
  const auto timingStart = recordTimings_ ? Clock::now() : Clock::time_point{};
  auto phaseStart = timingStart;
  const auto measure = [&](double &field) {
    if (recordTimings_) {
      const auto now = Clock::now();
      field = std::chrono::duration<double, std::milli>(now - phaseStart).count();
      phaseStart = now;
    }
  };
  timings_ = {};
  timings_.recorded = recordTimings_;

  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  if (isMultiplayer) {
    if (multiInput->players.size() > 64) {
      throw Error("validation_error", "Multiplayer input batch exceeds limit", "input.players");
    }
    for (const auto &pf : multiInput->players) {
      validateTypedInput(pf.input, is2D_);
    }
  } else {
    validateTypedInput(*singleInput, is2D_);
  }
  measure(timings_.inputMs);

  struct TickRollback {
    bool hasFullCheckpoint = false;
    InternalCheckpoint fullCheckpoint;
    bool savedScriptState = false;
    std::vector<std::pair<entt::entity, BehaviorRuntimeComponent>> savedBehaviors;
    std::vector<RuntimeEntity> removed;
    std::optional<std::pair<double, double>> cameraYawPitch;
    std::uint32_t rng = 1;
    bool savedLogs = false;
    std::vector<schema::NativeFrame2DLogsItem> prevLogs;
    bool savedOutputs = false;
    std::vector<schema::NativeSaveRequest> prevHostRequests;
    std::vector<schema::NativePresentationEvent> prevPresentation;
    bool committedPrePhysics = false;
    bool hasMultiplayerState = false;
    std::map<PlayerId, PlayerRosterEntry> roster;
    std::map<std::string, PlayerId, std::less<>> entityOwners;
    std::map<std::string, Vec3, std::less<>> angularVelocities;
    std::vector<PlayerLifecycleEvent> pendingPlayerEvents;
    std::uint32_t nextPlayerId = 1;
    std::uint32_t matchEpoch = 1;
  } rb;
  rb.rng = rng_;
  rb.cameraYawPitch = cameraYawPitch_;
  if (isMultiplayer || !roster_.empty() || !pendingPlayerEvents_.empty()) {
    rb.hasMultiplayerState = true;
    rb.roster = roster_;
    rb.entityOwners = entityOwners_;
    rb.angularVelocities = angularVelocities_;
    rb.pendingPlayerEvents = pendingPlayerEvents_;
    rb.nextPlayerId = nextPlayerId_;
    rb.matchEpoch = matchEpoch_;
  }
  measure(timings_.checkpointMs);

  try {
    checkCancellation();

    struct ResolvedPlayerTick {
      TickInput effectiveInput;
      ResolvedPlayerInvocation invocation;
      bool neutralizedThisTick = false;
      bool disconnectedGrace = false;
    };
    std::map<PlayerId, ResolvedPlayerTick> resolvedPlayers;
    std::vector<PlayerLifecycleEvent> tickPlayerEvents;

    if (!isMultiplayer) {
      if (firstPersonCamera_.has_value() && cameraYawPitch_.has_value()) {
        const auto &camera = *firstPersonCamera_;
        const double lookX = singleInput->look.has_value() ? singleInput->look->x : 0.0;
        const double lookY = singleInput->look.has_value() ? singleInput->look->y : 0.0;
        const double yaw = cameraYawPitch_->first - lookX * camera.sensitivity;
        cameraYawPitch_->first = std::remainder(yaw, 2 * std::acos(-1.));
        cameraYawPitch_->second = std::clamp(cameraYawPitch_->second - lookY * camera.sensitivity,
                                             camera.minPitch, camera.maxPitch);
      }
    } else {
      // Automatically expire disconnected players whose grace period has elapsed.
      (void)expireDisconnectedPlayers();
      tickPlayerEvents = std::move(pendingPlayerEvents_);
      pendingPlayerEvents_.clear();

      // Index accepted incoming frames per player, rejecting stale/duplicate sequences.
      std::map<PlayerId, const PlayerInputFrame *> acceptedIncoming;
      for (const auto &pf : multiInput->players) {
        const auto rIt = roster_.find(pf.playerId);
        if (rIt == roster_.end()) {
          continue;
        }
        const auto &entry = rIt->second;
        if (entry.connectionState == PlayerConnectionState::DisconnectedGrace) {
          continue;
        }
        if (pf.sequence > 0 && pf.sequence <= entry.lastProcessedSeq) {
          continue;
        }
        const auto prevAcc = acceptedIncoming.find(pf.playerId);
        if (prevAcc != acceptedIncoming.end()) {
          const std::uint32_t prevSeq = prevAcc->second->sequence;
          if (pf.sequence > 0 && prevSeq > 0 && pf.sequence <= prevSeq) {
            continue;
          }
        }
        acceptedIncoming[pf.playerId] = &pf;
      }

      const auto fp = firstPersonCamera_.value_or(schema::NativeGameFirstPersonCamera{});
      // Process players strictly in ascending PlayerId order.
      for (auto &[pid, entry] : roster_) {
        ResolvedPlayerTick rpt;
        rpt.invocation.ownerPlayerId = pid;
        rpt.invocation.ownerSpawnSlot = entry.spawnSlot;
        rpt.invocation.ownerTeam = entry.team;
        rpt.invocation.hasMultiplayerInput = true;
        const TickInput prevInput = entry.previousInput;

        if (entry.connectionState == PlayerConnectionState::DisconnectedGrace) {
          rpt.disconnectedGrace = true;
          rpt.neutralizedThisTick = true;
          rpt.effectiveInput = TickInput{};
          entry.missingInputTicks = 0;
          entry.previousInput = TickInput{};
        } else if (const auto inIt = acceptedIncoming.find(pid);
                   inIt != acceptedIncoming.end()) {
          const PlayerInputFrame &frame = *inIt->second;
          entry.missingInputTicks = 0;
          if (frame.sequence > 0) {
            entry.lastProcessedSeq = frame.sequence;
          }
          rpt.effectiveInput = frame.input;
          if (!is2D_ && rpt.effectiveInput.look.has_value()) {
            if (!entry.cameraYawPitch.has_value()) {
              entry.cameraYawPitch = std::pair<double, double>{fp.yaw, fp.pitch};
            }
            applyLookDeltaToYawPitch(*entry.cameraYawPitch, *rpt.effectiveInput.look, fp);
          }
          rpt.invocation.jumpEdge = rpt.effectiveInput.jump && !prevInput.jump;
          for (const auto &[actName, pressed] : rpt.effectiveInput.actions) {
            const auto pAct = prevInput.actions.find(actName);
            const bool wasPressed = pAct != prevInput.actions.end() && pAct->second;
            if (pressed && !wasPressed) {
              rpt.invocation.actionEdges.emplace(actName, true);
              rpt.invocation.justPressed.push_back(actName);
            }
          }
          entry.previousInput = rpt.effectiveInput;
          // Look deltas are impulses and are never persisted or repeated across ticks.
          entry.previousInput.look.reset();
        } else {
          if (entry.missingInputTicks < 255) {
            ++entry.missingInputTicks;
          }
          if (entry.missingInputTicks <= 3) {
            rpt.effectiveInput.move = prevInput.move;
            rpt.effectiveInput.jump = prevInput.jump;
            rpt.effectiveInput.actions = prevInput.actions;
            rpt.effectiveInput.look.reset();
            rpt.invocation.jumpEdge = false;
          } else {
            rpt.neutralizedThisTick = prevInput.move.has_value();
            rpt.effectiveInput = TickInput{};
            rpt.invocation.jumpEdge = false;
            entry.previousInput = TickInput{};
          }
        }
        resolvedPlayers.emplace(pid, std::move(rpt));
      }
    }

    const auto &rawConst = registry_.raw();
    const auto *brcStorage = rawConst.storage<BehaviorRuntimeComponent>();
    const bool anyBehaviors = !removed_.empty() || (brcStorage != nullptr && !brcStorage->empty());
    std::map<std::string, MovementIntent> intents;
    if (!isMultiplayer) {
      const bool jumpEdge = singleInput->jump && !previousInput_.jump;
      if (!is2D_) {
        for (auto [entity, identity, character] :
             rawConst
                 .view<IdentityComponent, schema::NativeGameCharacter>(
                     entt::exclude<PendingDestroyTag>)
                 .each()) {
          (void)entity;
          (void)character;
          MovementIntent intent;
          intent.move = singleInput->move.value_or(Vec3{0.0, 0.0, 0.0});
          intent.jump = jumpEdge;
          intent.actions = singleInput->actions;
          intents.emplace(identity.id, std::move(intent));
        }
      } else if (singleInput->move.has_value()) {
        for (auto [entity, identity, body] :
             rawConst
                 .view<IdentityComponent, schema::NativeGame2dEntityBody2d>(
                     entt::exclude<PendingDestroyTag>)
                 .each()) {
          (void)entity;
          (void)body;
          MovementIntent intent;
          intent.move = *singleInput->move;
          intent.jump = jumpEdge;
          intent.actions = singleInput->actions;
          intents.emplace(identity.id, std::move(intent));
        }
      }
    } else {
      // Multiplayer: route movement strictly by entity ownership so unowned characters receive
      // neutral/no player input and each owned character moves independently.
      if (!is2D_) {
        for (auto [entity, identity, character] :
             rawConst
                 .view<IdentityComponent, schema::NativeGameCharacter>(
                     entt::exclude<PendingDestroyTag>)
                 .each()) {
          (void)entity;
          (void)character;
          const auto owner = ownerOfEntity(identity.id);
          if (!owner.has_value()) {
            continue;
          }
          const auto rpIt = resolvedPlayers.find(*owner);
          if (rpIt == resolvedPlayers.end()) {
            continue;
          }
          const auto &rp = rpIt->second;
          MovementIntent intent;
          intent.move = rp.effectiveInput.move.value_or(Vec3{0.0, 0.0, 0.0});
          intent.jump = rp.invocation.jumpEdge;
          intent.actions = rp.effectiveInput.actions;
          intents.emplace(identity.id, std::move(intent));
        }
      } else {
        const auto &doc2d = std::get<schema::NativeGame2dDocument>(typedDocument_);
        schema::NativeGame2dVector activeGravity =
            doc2d.omittedFields_.test(schema::NativeGame2dDocument::kOmitted_gravity)
                ? schema::NativeGame2dVector{0.0, -9.81}
                : doc2d.gravity;
        for (const auto &scene : doc2d.scenes) {
          if (scene.id == sceneId_ && scene.gravity.has_value()) {
            activeGravity = *scene.gravity;
            break;
          }
        }
        const bool hasVerticalGravity = activeGravity.y != 0.0;
        for (auto [entity, identity, body] :
             rawConst
                 .view<IdentityComponent, schema::NativeGame2dEntityBody2d>(
                     entt::exclude<PendingDestroyTag>)
                 .each()) {
          const auto owner = ownerOfEntity(identity.id);
          if (!owner.has_value()) {
            continue;
          }
          const auto rpIt = resolvedPlayers.find(*owner);
          if (rpIt == resolvedPlayers.end()) {
            continue;
          }
          const auto &rp = rpIt->second;
          if (rp.effectiveInput.move.has_value()) {
            MovementIntent intent;
            intent.move = *rp.effectiveInput.move;
            intent.jump = rp.invocation.jumpEdge;
            intent.actions = rp.effectiveInput.actions;
            intents.emplace(identity.id, std::move(intent));
          } else {
            // Absent movement on an owned 2D actor (action-only frame, empty
            // frame, expired missing input, or disconnect grace) neutralizes
            // player-driven velocity while preserving gravity-driven vertical
            // velocity, matching 3D multiplayer semantics.
            const bool hasBodyVerticalGravity =
                hasVerticalGravity && body.gravityScale.value_or(1.0) != 0.0;
            double preservedVy = 0.0;
            if (hasBodyVerticalGravity) {
              if (const auto *ps = rawConst.try_get<PhysicsState2D>(entity);
                  ps && ps->velocity.has_value()) {
                preservedVy = ps->velocity->y;
              }
            }
            MovementIntent intent;
            intent.move = schema::NativeGame2dVector{0.0, preservedVy};
            intent.jump = false;
            intent.actions = rp.effectiveInput.actions;
            intents.emplace(identity.id, std::move(intent));
          }
        }
      }
    }

    if (anyBehaviors) {
      scriptCamera_ = resolveCameraAimTyped();
      if (isMultiplayer && !is2D_) {
        for (auto &[pid, rp] : resolvedPlayers) {
          if (const auto rIt = roster_.find(pid); rIt != roster_.end()) {
            rp.invocation.cameraAim = resolveCameraAimForPlayerTyped(rIt->second);
          }
        }
      }
    } else {
      scriptCamera_ = ScriptCameraAim{};
    }

    auto resolveEntityScriptArgs =
        [&](std::string_view eid) -> std::pair<const TickInput *, const ResolvedPlayerInvocation *> {
      if (!isMultiplayer) {
        return {singleInput, nullptr};
      }
      if (const auto owner = ownerOfEntity(eid); owner.has_value()) {
        if (const auto rpIt = resolvedPlayers.find(*owner); rpIt != resolvedPlayers.end()) {
          return {&rpIt->second.effectiveInput, &rpIt->second.invocation};
        }
      }
      return {&neutralInput, nullptr};
    };

    std::vector<schema::NativeSaveRequest> stagedHostRequests;
    ScriptHost::TickBudgetScope scriptBudget(scripts_);
    std::vector<TaggedCommand> commands;
    std::unordered_set<std::string> destroyedThisTick;
    bool leavingScene = false;
    rb.prevLogs = std::move(logs_);
    rb.savedLogs = true;
    logs_.clear();

    if (anyBehaviors) {
      const ScriptWorld scriptWorld(ensureEntityView());
      std::map<std::string, std::vector<ContactEvent>> contactIndex;
      for (const auto &re : events_) {
        if (const auto *c = std::get_if<schema::NativeGameEventOption0>(&re.event)) {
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
      // Snapshot pre-script BehaviorRuntimeComponent state for atomic rollback.
      {
        const auto brcView =
            registry_.raw().view<BehaviorRuntimeComponent>(entt::exclude<PendingDestroyTag>);
        rb.savedBehaviors.reserve(brcView.size_hint());
        for (auto [entity, brc] : brcView.each()) {
          rb.savedBehaviors.emplace_back(entity, brc);
        }
      }
      rb.removed = removed_;
      rb.savedScriptState = true;

      for (const auto &e : removed_) {
        const auto &eid = entityIdOf(e);
        for (const auto &b : entityBehaviorsOf(e)) {
          const auto srcIt = sources_.find(b.scriptId);
          if (srcIt != sources_.end() && !srcIt->second.program.hasOnDestroy) {
            continue;
          }
          checkCancellation();
          scriptBudget.checkBudget();
          ScriptLifecycle life;
          life.destroy = true;
          const auto [entityInput, playerCtx] = resolveEntityScriptArgs(eid);
          auto result = invokeTyped(entt::null, eid, b, *entityInput, scriptWorld, life, playerCtx);
          appendScriptResultCommands(commands, eid, result, nullptr);
        }
      }
      removed_.clear();

      // Rule 1: Materialize entity handles before invoking scripts.
      std::vector<entt::entity> scriptedEntities;
      {
        const auto view = registry_.raw().view<IdentityComponent, BehaviorRuntimeComponent>(
            entt::exclude<PendingDestroyTag>);
        scriptedEntities.reserve(view.size_hint());
        for (const entt::entity entity : view) {
          scriptedEntities.push_back(entity);
        }
      }
      if (registry_.poolsDirty()) {
        std::sort(scriptedEntities.begin(), scriptedEntities.end(),
                  [this](entt::entity a, entt::entity b) {
                    return registry_.idOf(a) < registry_.idOf(b);
                  });
      }

      for (const entt::entity entity : scriptedEntities) {
        if (!registry_.isValid(entity)) {
          continue;
        }
        const auto *identity = registry_.raw().try_get<IdentityComponent>(entity);
        const auto *ref = registry_.raw().try_get<ImmutableAuthoredRef>(entity);
        if (!identity || !ref) {
          continue;
        }
        // Rule 2: Copy id and shared immutable ref so no EnTT pointer crosses invokeTyped.
        const std::string eid = identity->id;
        const ImmutableAuthoredRef authoredCopy = *ref;
        const auto behaviors = authoredBehaviorsOf(authoredCopy);
        if (behaviors.empty()) {
          continue;
        }
        for (const auto &b : behaviors) {
          checkCancellation();
          scriptBudget.checkBudget();
          bool started = false;
          if (const auto *brc = registry_.raw().try_get<BehaviorRuntimeComponent>(entity)) {
            if (const auto it = brc->behaviors.find(b.id); it != brc->behaviors.end()) {
              started = it->second.started;
            }
          }
          ScriptLifecycle life;
          life.start = !started;
          life.started = started;
          life.sceneEnter = !started;
          if (!tickPlayerEvents.empty()) {
            life.playerEvents = tickPlayerEvents;
          }
          if (const auto cIt = contactIndex.find(eid); cIt != contactIndex.end()) {
            life.contacts = cIt->second;
          }
          const auto [entityInput, playerCtx] = resolveEntityScriptArgs(eid);
          auto result = invokeTyped(entity, eid, b, *entityInput, scriptWorld, life, playerCtx);
          appendScriptResultCommands(commands, eid, result, nullptr);
        }
      }

      leavingScene = std::any_of(commands.begin(), commands.end(), [](const TaggedCommand &tc) {
        return isTransitionCommand(tc.command);
      });
      if (leavingScene) {
        for (auto [entity, identity] :
             registry_.raw().view<IdentityComponent>(entt::exclude<PendingDestroyTag>).each()) {
          (void)entity;
          destroyedThisTick.insert(identity.id);
        }
        for (const entt::entity entity : scriptedEntities) {
          if (!registry_.isValid(entity)) {
            continue;
          }
          const auto *identity = registry_.raw().try_get<IdentityComponent>(entity);
          const auto *ref = registry_.raw().try_get<ImmutableAuthoredRef>(entity);
          if (!identity || !ref) {
            continue;
          }
          const std::string eid = identity->id;
          const ImmutableAuthoredRef authoredCopy = *ref;
          for (const auto &b : authoredBehaviorsOf(authoredCopy)) {
            const auto srcIt = sources_.find(b.scriptId);
            if (srcIt != sources_.end() && !srcIt->second.program.hasOnDestroy) {
              continue;
            }
            checkCancellation();
            scriptBudget.checkBudget();
            ScriptLifecycle life;
            life.destroy = true;
            const auto [entityInput, playerCtx] = resolveEntityScriptArgs(eid);
            auto result = invokeTyped(entity, eid, b, *entityInput, scriptWorld, life, playerCtx);
            appendScriptResultCommands(commands, eid, result, nullptr);
          }
        }
      }
      scriptBudget.checkBudget();
    }
    measure(timings_.scriptsMs);

    struct PendingSpawn {
      std::variant<schema::NativeGameEntity, schema::NativeGame2dEntity> entity;
    };
    std::vector<PendingSpawn> pendingSpawns;
    std::vector<std::string> pendingDespawnRoots;
    std::vector<SpatialQuery> newQueries;
    std::vector<RuntimeEvent> nextEvents;
    std::vector<schema::NativePresentationEvent> stagedPresentation;
    std::vector<PhysicsCommand> stagedPhysicsCommands;
    std::vector<StagedEntityMutation> stagedEntityMutations;
    std::vector<std::pair<std::string, UiWidgetOverride>> stagedUiEdits;
    std::vector<std::tuple<PlayerId, std::string, UiWidgetOverride>> stagedPlayerUiEdits;
    std::map<PlayerId, double> stagedPlayerScoreDeltas;
    std::vector<schema::NativePresentationEvent> stagedMusic = music_;
    bool musicModified = false;
    double stagedScoreDelta = 0.0;
    std::string transition;

    auto processMainCommand = [&](const TaggedCommand &tc) {
      const std::string &srcId = tc.sourceEntityId;
      std::visit(
          [&](const auto &dimCmd) {
            std::visit(
                [&](const auto &cmd) {
                  using T = std::decay_t<decltype(cmd)>;
                  if constexpr (std::is_same_v<T, schema::NativeSaveCommand>) {
                    if (stagedHostRequests.size() >= 4) {
                      throw Error("resource_limit", "At most four save requests per tick");
                    }
                    validateSaveSlot(schema::toJsonString(cmd.scope), std::string_view{cmd.slot});
                    validateSaveMapData(cmd.data);
                    schema::NativeSaveRequestSave req;
                    req.kind = "save";
                    req.scope = cmd.scope;
                    req.slot = cmd.slot;
                    req.data = cmd.data;
                    req.generation = static_cast<std::int64_t>(generation_);
                    req.tick = static_cast<std::int64_t>(tick_ + 1);
                    req.sequence = static_cast<std::int64_t>(stagedHostRequests.size());
                    req.omittedFields_.reset();
                    stagedHostRequests.emplace_back(std::move(req));
                  } else if constexpr (std::is_same_v<T, schema::NativeLoadCommand>) {
                    if (stagedHostRequests.size() >= 4) {
                      throw Error("resource_limit", "At most four save requests per tick");
                    }
                    validateSaveSlot(schema::toJsonString(cmd.scope), std::string_view{cmd.slot});
                    schema::NativeSaveRequestLoad req;
                    req.kind = "load";
                    req.scope = cmd.scope;
                    req.slot = cmd.slot;
                    req.generation = static_cast<std::int64_t>(generation_);
                    req.tick = static_cast<std::int64_t>(tick_ + 1);
                    req.sequence = static_cast<std::int64_t>(stagedHostRequests.size());
                    req.omittedFields_.reset();
                    stagedHostRequests.emplace_back(std::move(req));
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandUi>) {
                    const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&typedDocument_);
                    const auto widgetKind = doc3d ? findUiWidgetKind(*doc3d, cmd.id) : std::nullopt;
                    if (!widgetKind.has_value()) {
                      throw Error("command_error", "Unknown UI widget", "ui/" + cmd.id);
                    }
                    UiWidgetOverride patch;
                    if (cmd.text.has_value()) {
                      if (*widgetKind != "text") {
                        throw Error("command_error", "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      patch.text = *cmd.text;
                    }
                    if (cmd.value.has_value()) {
                      if (*widgetKind != "bar") {
                        throw Error("command_error", "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      patch.value = *cmd.value;
                    }
                    if (cmd.max.has_value()) {
                      if (*widgetKind != "bar") {
                        throw Error("command_error", "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      patch.max = *cmd.max;
                    }
                    if (cmd.visible.has_value()) {
                      patch.visible = *cmd.visible;
                    }
                    if (!patch.empty()) {
                      if (isMultiplayer) {
                        if (const auto owner = ownerOfEntity(srcId);
                            owner.has_value() && roster_.contains(*owner)) {
                          stagedPlayerUiEdits.emplace_back(*owner, cmd.id, std::move(patch));
                        } else {
                          stagedUiEdits.emplace_back(cmd.id, std::move(patch));
                        }
                      } else {
                        stagedUiEdits.emplace_back(cmd.id, std::move(patch));
                      }
                    }
                  } else if constexpr (std::is_same_v<
                                           T, schema::NativeGameScriptCommandEmitParticles>) {
                    schema::NativePresentationEventOption0 ev;
                    ev.generation = static_cast<std::int64_t>(generation_);
                    ev.tick = static_cast<std::int64_t>(tick_ + 1);
                    ev.id =
                        std::to_string(tick_ + 1) + ":" + std::to_string(stagedPresentation.size());
                    ev.entityId = cmd.entityId.value_or(srcId);
                    ev.presentationType = "emitter";
                    ev.kind = "particles";
                    ev.emitter = cmd.emitter;
                    ev.count = cmd.count;
                    ev.omittedFields_.reset();
                    stagedPresentation.emplace_back(std::move(ev));
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandMove>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isValid(target) ||
                        !registry_.raw().all_of<schema::NativeGameCharacter>(target)) {
                      throw Error("command_error", "Movement target is not a character");
                    }
                    MovementIntent mi;
                    mi.move = cmd.direction;
                    mi.jump = cmd.jump.value_or(false);
                    intents[targetId] = std::move(mi);
                  } else if constexpr (std::is_same_v<T, schema::NativeGame2dScriptCommandMove>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isValid(target) ||
                        !registry_.raw().all_of<schema::NativeGame2dEntityBody2d>(target)) {
                      throw Error("command_error", "Movement target is not a character");
                    }
                    MovementIntent mi;
                    mi.move = cmd.direction;
                    mi.jump = false;
                    intents[targetId] = std::move(mi);
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandSetPosition> ||
                      std::is_same_v<T, schema::NativeGameScriptCommandSetVelocity> ||
                      std::is_same_v<T, schema::NativeGameScriptCommandApplyImpulse> ||
                      std::is_same_v<T, schema::NativeGame2dScriptCommandSetPosition> ||
                      std::is_same_v<T, schema::NativeGame2dScriptCommandSetVelocity>) {
                    auto copy = cmd;
                    if (!copy.entityId.has_value()) {
                      copy.entityId = srcId;
                    }
                    stagedPhysicsCommands.emplace_back(std::move(copy));
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGameScriptCommandSetVisual>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isValid(target)) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    if (registry_.raw()
                            .any_of<schema::NativeGameBody, schema::NativeGameCollider,
                                    schema::NativeGameCharacter>(target)) {
                      throw Error("command_error",
                                  "3D visual rotation requires a nonphysical entity");
                    }
                    const auto rotation = cmd.rotation;
                    double norm = 0;
                    for (const auto value : rotation) {
                      norm += value * value;
                    }
                    if (std::abs(norm - 1.0) > 0.0001) {
                      throw Error("command_error", "Visual rotation quaternion must be normalized");
                    }
                    stagedEntityMutations.emplace_back(MutSetVisual3D{target, rotation});
                  } else if constexpr (std::is_same_v<
                                           T, schema::NativeGame2dScriptCommandPlayAnimation>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isValid(target)) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    if (!registry_.raw().all_of<schema::NativeGame2dEntitySprite>(target)) {
                      throw Error("command_error", "Unknown sprite entity");
                    }
                    const auto *animator =
                        registry_.raw().try_get<schema::NativeGame2dEntityAnimator>(target);
                    if (!animator || !animator->clips.has_value() ||
                        !animator->clips->contains(cmd.clip)) {
                      throw Error("command_error", "Unknown animation clip");
                    }
                    stagedEntityMutations.emplace_back(
                        MutPlayAnimation2D{target, cmd.clip, tick_ + 1});
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGame2dScriptCommandSetVisual>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isValid(target)) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    if (!registry_.raw().all_of<schema::NativeGame2dEntitySprite>(target)) {
                      throw Error("command_error", "Unknown sprite entity");
                    }
                    stagedEntityMutations.emplace_back(MutSetVisual2D{target, cmd.visual});
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandSpawn> ||
                                       std::is_same_v<T, schema::NativeGame2dScriptCommandSpawn>) {
                    pendingSpawns.push_back(PendingSpawn{cmd.entity});
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandDespawn>) {
                    pendingDespawnRoots.push_back(cmd.entityId.value_or(srcId));
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandScore>) {
                    if (isMultiplayer) {
                      if (const auto owner = ownerOfEntity(srcId);
                          owner.has_value() && roster_.contains(*owner)) {
                        stagedPlayerScoreDeltas[*owner] += cmd.amount;
                      } else {
                        stagedScoreDelta += cmd.amount;
                      }
                    } else {
                      stagedScoreDelta += cmd.amount;
                    }
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandHealth>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isValid(target)) {
                      throw Error("command_error", "Unknown health entity");
                    }
                    stagedEntityMutations.emplace_back(MutHealth{target, cmd.amount});
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandEmit>) {
                    schema::NativeGameEventOption1 ev;
                    ev.kind = "emit";
                    ev.name = cmd.name;
                    ev.data = cmd.data;
                    ev.entityId = cmd.entityId;
                    ev.omittedFields_.reset();
                    nextEvents.push_back(makeRuntimeEvent(std::move(ev), tc.emitDataValue));
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGameScriptCommandTransition>) {
                    transition = cmd.sceneId;
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandQuery>) {
                    SpatialQuery q;
                    q.queryId = cmd.queryId;
                    q.ownerId = srcId;
                    q.kind = "raycast";
                    q.origin = cmd.origin;
                    q.direction = cmd.direction;
                    q.maxDistance = cmd.maxDistance;
                    newQueries.push_back(std::move(q));
                  } else if constexpr (std::is_same_v<T, schema::NativeGame2dScriptCommandQuery>) {
                    SpatialQuery q;
                    q.queryId = cmd.queryId;
                    q.ownerId = srcId;
                    q.kind = "raycast";
                    q.origin = cmd.origin;
                    q.direction = cmd.direction;
                    q.maxDistance = cmd.maxDistance;
                    newQueries.push_back(std::move(q));
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandAudio> ||
                                       std::is_same_v<T, schema::NativeGame2dScriptCommandAudio>) {
                    schema::NativePresentationEventOption1 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = cmd.id.value_or(std::to_string(tick_ + 1) + ":" +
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
                        throw Error("resource_limit", "Continuing music limit exceeded");
                      }
                      stagedMusic.emplace_back(p);
                      musicModified = true;
                    }
                    stagedPresentation.emplace_back(std::move(p));
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGameScriptCommandStopAudio>) {
                    schema::NativePresentationEventOption2 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id =
                        std::to_string(tick_ + 1) + ":" + std::to_string(stagedPresentation.size());
                    p.entityId = srcId;
                    p.presentationType = "audio";
                    p.kind = "stop";
                    p.voiceId = cmd.voiceId;
                    p.omittedFields_.reset();
                    eraseMusicById(stagedMusic, cmd.voiceId);
                    musicModified = true;
                    stagedPresentation.emplace_back(std::move(p));
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGameScriptCommandParticles> ||
                                       std::is_same_v<T,
                                                      schema::NativeGame2dScriptCommandParticles>) {
                    schema::NativePresentationEventOption3 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id =
                        std::to_string(tick_ + 1) + ":" + std::to_string(stagedPresentation.size());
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
    auto expandSpawn = [&](const auto &spawnEntity, std::span<const RuntimeEntity> existingView) {
      const auto &eid = spawnEntity.id;
      if (usedIds_.contains(eid) || pendingSpawnIds.contains(eid) ||
          registry_.findById(eid) != entt::null) {
        throw Error("command_error", "Spawn id already exists");
      }
      auto created = validateAndExpandSpawnEntityTyped(typedDocument_, existingView, spawnEntity);
      for (auto &item : created) {
        const auto &cid = entityIdOf(item);
        if (usedIds_.contains(cid) || !pendingSpawnIds.insert(cid).second) {
          throw Error("command_error", "Spawn id was already used in this session");
        }
        setEntitySpawnTick(item, tick_ + 1);
        preExpandedSpawns.push_back(std::move(item));
      }
    };
    if (!pendingSpawns.empty()) {
      const auto existingView = ensureEntityView();
      for (const auto &ps : pendingSpawns) {
        std::visit([&](const auto &spawnEntity) { expandSpawn(spawnEntity, existingView); },
                   ps.entity);
      }
    }

    checkCancellation();

    // Determine if any post-physics structural flush step can throw (e.g., Phase 1 onDestroy
    // scripts, cascading despawns, active camera despawn, or parented spawn against a despawn).
    bool mightThrowPostPhysics = false;
    {
      std::vector<entt::entity> candidateDespawnHandles;
      candidateDespawnHandles.reserve(pendingDespawnRoots.size());
      for (const auto &rootId : pendingDespawnRoots) {
        const entt::entity handle = registry_.findById(rootId);
        if (registry_.isValid(handle)) {
          candidateDespawnHandles.push_back(handle);
        }
      }
      for (auto [entity, meta, gp] : registry_.raw()
                                         .view<LifecycleMetaComponent, schema::NativeGameGameplay>(
                                             entt::exclude<PendingDestroyTag>)
                                         .each()) {
        bool mayDespawn = gp.collectible;
        if (!mayDespawn && gp.lifetimeTicks.has_value()) {
          if (meta.runtimeAge + 1 >= static_cast<std::uint64_t>(*gp.lifetimeTicks)) {
            mayDespawn = true;
          }
        }
        if (mayDespawn) {
          candidateDespawnHandles.push_back(entity);
        }
      }
      if (!candidateDespawnHandles.empty()) {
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
              const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDocument_);
              for (const auto &scene : doc3d.scenes) {
                if (scene.id == sceneId_) {
                  activeCamId = scene.activeCameraId.value_or(std::string{});
                  break;
                }
              }
            }
          }
          for (const entt::entity doomed :
               registry_.collectSubtreeDestroyOrder(candidateDespawnHandles)) {
            if (const auto *ref = registry_.raw().try_get<ImmutableAuthoredRef>(doomed);
                ref != nullptr && registry_.raw().all_of<BehaviorRuntimeComponent>(doomed)) {
              for (const auto &b : authoredBehaviorsOf(*ref)) {
                const auto srcIt = sources_.find(b.scriptId);
                if (srcIt == sources_.end() || srcIt->second.program.hasOnDestroy) {
                  mightThrowPostPhysics = true;
                  break;
                }
              }
              if (mightThrowPostPhysics) {
                break;
              }
            }
            if (!activeCamId.empty() && registry_.idOf(doomed) == activeCamId) {
              mightThrowPostPhysics = true;
              break;
            }
          }
        }
      }
    }

    bool willRunLateUpdate = false;
    if (anyScriptHasLateUpdate_ && !leavingScene) {
      for (auto [entity, brc, ref] : registry_.raw()
                                         .view<BehaviorRuntimeComponent, ImmutableAuthoredRef>(
                                             entt::exclude<PendingDestroyTag>)
                                         .each()) {
        (void)entity;
        (void)brc;
        for (const auto &b : authoredBehaviorsOf(ref)) {
          const auto srcIt = sources_.find(b.scriptId);
          if (srcIt != sources_.end() && srcIt->second.program.hasOnLateUpdate) {
            willRunLateUpdate = true;
            break;
          }
        }
        if (willRunLateUpdate) {
          break;
        }
      }
    }

    // Capture a full physics/registry checkpoint before mutating committed state
    // whenever any staged mutation, structural change, query, transition,
    // post-physics script hook, or cascade destroy can occur.
    const bool hasPostValidationWork =
        !transition.empty() || !stagedPhysicsCommands.empty() || mightThrowPostPhysics ||
        willRunLateUpdate || !stagedHostRequests.empty() || !stagedPresentation.empty() ||
        musicModified || stagedScoreDelta != 0.0 || !stagedUiEdits.empty() ||
        !stagedPlayerUiEdits.empty() || !stagedPlayerScoreDeltas.empty() ||
        !stagedEntityMutations.empty() || !preExpandedSpawns.empty() ||
        !pendingDespawnRoots.empty() || !newQueries.empty();
    if (hasPostValidationWork) {
      rb.fullCheckpoint = captureInternalCheckpoint();
      rb.fullCheckpoint.rngState = rb.rng;
      rb.fullCheckpoint.cameraYawPitch = rb.cameraYawPitch;
      if (rb.hasMultiplayerState) {
        rb.fullCheckpoint.roster = rb.roster;
        rb.fullCheckpoint.entityOwners = rb.entityOwners;
        rb.fullCheckpoint.angularVelocities = rb.angularVelocities;
        rb.fullCheckpoint.pendingPlayerEvents = rb.pendingPlayerEvents;
        rb.fullCheckpoint.nextPlayerId = rb.nextPlayerId;
        rb.fullCheckpoint.matchEpoch = rb.matchEpoch;
      }
      if (rb.savedScriptState && rb.fullCheckpoint.registry.has_value()) {
        auto &cpRaw = rb.fullCheckpoint.registry->raw();
        for (const auto &[entity, savedBrc] : rb.savedBehaviors) {
          cpRaw.emplace_or_replace<BehaviorRuntimeComponent>(entity, savedBrc);
        }
        rb.fullCheckpoint.removed = rb.removed;
      }
      rb.hasFullCheckpoint = true;
    }

    // Commit staged non-physics mutations.
    rb.prevHostRequests = std::move(hostRequests_);
    rb.prevPresentation = std::move(presentation_);
    rb.savedOutputs = true;
    rb.committedPrePhysics = true;
    hostRequests_ = std::move(stagedHostRequests);
    presentation_ = std::move(stagedPresentation);
    if (musicModified) {
      music_ = std::move(stagedMusic);
    }
    score_ += stagedScoreDelta;
    for (const auto &[pid, delta] : stagedPlayerScoreDeltas) {
      if (const auto rIt = roster_.find(pid); rIt != roster_.end()) {
        rIt->second.playerScore += delta;
      }
    }
    for (const auto &[widgetId, patch] : stagedUiEdits) {
      mergeUiWidgetOverride(uiOverrides_[widgetId], patch);
    }
    for (const auto &[pid, widgetId, patch] : stagedPlayerUiEdits) {
      if (const auto rIt = roster_.find(pid); rIt != roster_.end()) {
        mergeUiWidgetOverride(rIt->second.privateUiOverrides[widgetId], patch);
      }
    }
    if (!stagedEntityMutations.empty()) {
      auto &raw = registry_.raw();
      for (const auto &mutation : stagedEntityMutations) {
        std::visit(
            [&](const auto &m) {
              using M = std::decay_t<decltype(m)>;
              if constexpr (std::is_same_v<M, MutSetVisual3D>) {
                schema::NativeGame3dVisualOverride ov;
                ov.rotation = m.rotation;
                ov.omittedFields_.reset();
                raw.emplace_or_replace<VisualOverride3D>(m.entity, VisualOverride3D{std::move(ov)});
              } else if constexpr (std::is_same_v<M, MutPlayAnimation2D>) {
                raw.emplace_or_replace<ActiveClip2D>(m.entity, ActiveClip2D{m.clip, m.tick});
              } else if constexpr (std::is_same_v<M, MutSetVisual2D>) {
                auto &vo = raw.get_or_emplace<VisualOverride2D>(m.entity);
                mergeVisualOverride2D(vo.value, m.patch);
              } else if constexpr (std::is_same_v<M, MutHealth>) {
                applyHealthDelta(registry_, m.entity, m.delta);
              }
            },
            mutation);
      }
      entityViewDirty_ = true;
    }
    for (const auto &pc : stagedPhysicsCommands) {
      physics_->commandTyped(pc);
    }
    measure(timings_.commandsMs);

    physics_->stepTyped(intents);
    measure(timings_.physicsMs);

    auto syncSpatialToRegistry = [&]() {
      const auto spatial = physics_->entitiesTyped();
      if (spatial.empty()) {
        return;
      }
      auto &raw = registry_.raw();
      for (const auto &s : spatial) {
        const entt::entity entity = registry_.findById(s.id);
        if (!registry_.isValid(entity)) {
          continue;
        }
        if (!is2D_) {
          if (const auto *t3 = std::get_if<schema::NativeGameTransform>(&s.transform)) {
            raw.emplace_or_replace<schema::NativeGameTransform>(entity, *t3);
            raw.get<LifecycleMetaComponent>(entity).transformWritten = true;
          }
          if (s.velocity.has_value() || s.grounded.has_value()) {
            auto &ps = raw.get_or_emplace<PhysicsState3D>(entity);
            if (s.velocity.has_value()) {
              if (const auto *v3 = std::get_if<Vec3>(&*s.velocity)) {
                ps.velocity = *v3;
              }
            }
            if (s.grounded.has_value()) {
              ps.grounded = s.grounded;
            }
          }
          if (s.angularVelocity.has_value()) {
            angularVelocities_[s.id] = *s.angularVelocity;
          } else if (const auto angVel = physics_->angularVelocityTyped(s.id); angVel.has_value()) {
            angularVelocities_[s.id] = *angVel;
          } else if (!angularVelocities_.empty()) {
            angularVelocities_.erase(s.id);
          }
        } else {
          if (const auto *t2 = std::get_if<schema::NativeGame2dTransform>(&s.transform)) {
            raw.emplace_or_replace<schema::NativeGame2dTransform>(entity, *t2);
            raw.get<LifecycleMetaComponent>(entity).transformWritten = true;
          }
          if (s.velocity.has_value() || s.touching.has_value()) {
            auto &ps = raw.get_or_emplace<PhysicsState2D>(entity);
            if (s.velocity.has_value()) {
              if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&*s.velocity)) {
                ps.velocity = *v2;
              }
            }
            if (s.touching.has_value()) {
              ps.touching = *s.touching;
              ps.grounded = s.touching->down;
            }
          }
        }
      }
      entityViewDirty_ = true;
    };
    syncSpatialToRegistry();
    measure(timings_.spatialSyncMs);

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
      ev.phase = previousContacts.contains(ck) ? schema::NativeGameEventOption0Phase::Stay
                                               : schema::NativeGameEventOption0Phase::Enter;
      ev.normalX = contact.normalX;
      ev.normalY = contact.normalY;
      ev.omittedFields_.reset();
      nextEvents.push_back(makeRuntimeEvent(std::move(ev)));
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
        nextEvents.push_back(makeRuntimeEvent(std::move(ev)));
      }
    }
    contacts_ = std::move(touching);

    queries_.clear();
    for (const auto &q : newQueries) {
      auto result = physics_->queryTyped(q);
      result.ownerId = q.ownerId;
      queries_.push_back(std::move(result));
    }

    if (registry_.poolsDirty()) {
      registry_.syncPoolOrder();
    }

    for (auto [entity, identity, meta, gp] :
         registry_.raw()
             .view<IdentityComponent, LifecycleMetaComponent, schema::NativeGameGameplay>(
                 entt::exclude<PendingDestroyTag>)
             .each()) {
      (void)entity;
      if (gp.lifetimeTicks.has_value()) {
        const auto age = meta.runtimeAge + 1;
        meta.runtimeAge = age;
        entityViewDirty_ = true;
        if (age >= static_cast<std::uint64_t>(*gp.lifetimeTicks)) {
          pendingDespawnRoots.push_back(identity.id);
        }
      }
      if (gp.collectible && touchingEntities.contains(identity.id)) {
        bool creditedPlayer = false;
        if (isMultiplayer && !entityOwners_.empty()) {
          PlayerId winner = kNoPlayerId;
          for (const auto &contact : contacts_) {
            std::string_view peer;
            if (contact.a == identity.id) {
              peer = contact.b;
            } else if (contact.b == identity.id) {
              peer = contact.a;
            } else {
              continue;
            }
            if (const auto own = ownerOfEntity(peer); own.has_value() && roster_.contains(*own)) {
              if (winner == kNoPlayerId || *own < winner) {
                winner = *own;
              }
            }
          }
          if (winner != kNoPlayerId) {
            roster_[winner].playerScore += gp.scoreValue;
            creditedPlayer = true;
          }
        }
        if (!creditedPlayer) {
          score_ += gp.scoreValue;
        }
        pendingDespawnRoots.push_back(identity.id);
        schema::NativeGameEventOption2 col;
        col.kind = "collected";
        col.entityId = identity.id;
        col.omittedFields_.reset();
        nextEvents.push_back(makeRuntimeEvent(std::move(col)));
      }
    }

    std::size_t totalCommands = commands.size();
    bool structureChanged = !preExpandedSpawns.empty();

    auto applyFlushCommand = [&](const TaggedCommand &tc, std::vector<std::string> *nextDespawns,
                                 std::span<const RuntimeEntity> flushView,
                                 bool *physicsMutated = nullptr) {
      const std::string &srcId = tc.sourceEntityId;
      std::visit(
          [&](const auto &dimCmd) {
            std::visit(
                [&](const auto &cmd) {
                  using T = std::decay_t<decltype(cmd)>;
                  if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandDespawn>) {
                    if (nextDespawns) {
                      nextDespawns->push_back(cmd.entityId.value_or(srcId));
                    }
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandSpawn> ||
                                       std::is_same_v<T, schema::NativeGame2dScriptCommandSpawn>) {
                    expandSpawn(cmd.entity, flushView);
                    structureChanged = true;
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandScore>) {
                    if (isMultiplayer) {
                      if (const auto owner = ownerOfEntity(srcId);
                          owner.has_value() && roster_.contains(*owner)) {
                        roster_[*owner].playerScore += cmd.amount;
                      } else {
                        score_ += cmd.amount;
                      }
                    } else {
                      score_ += cmd.amount;
                    }
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandEmit>) {
                    schema::NativeGameEventOption1 ev;
                    ev.kind = "emit";
                    ev.name = cmd.name;
                    ev.data = cmd.data;
                    ev.entityId = cmd.entityId;
                    ev.omittedFields_.reset();
                    nextEvents.push_back(makeRuntimeEvent(std::move(ev), tc.emitDataValue));
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGameScriptCommandTransition>) {
                    if (!sceneExistsInDocument(typedDocument_, cmd.sceneId)) {
                      throw Error("command_error", "Unknown target scene");
                    }
                    transition = cmd.sceneId;
                  } else if constexpr (std::is_same_v<T, schema::NativeSaveCommand>) {
                    if (hostRequests_.size() >= 4) {
                      throw Error("resource_limit", "At most four save requests per tick");
                    }
                    validateSaveSlot(schema::toJsonString(cmd.scope), std::string_view{cmd.slot});
                    validateSaveMapData(cmd.data);
                    schema::NativeSaveRequestSave req;
                    req.kind = "save";
                    req.scope = cmd.scope;
                    req.slot = cmd.slot;
                    req.data = cmd.data;
                    req.generation = static_cast<std::int64_t>(generation_);
                    req.tick = static_cast<std::int64_t>(tick_ + 1);
                    req.sequence = static_cast<std::int64_t>(hostRequests_.size());
                    req.omittedFields_.reset();
                    hostRequests_.emplace_back(std::move(req));
                  } else if constexpr (std::is_same_v<T, schema::NativeLoadCommand>) {
                    if (hostRequests_.size() >= 4) {
                      throw Error("resource_limit", "At most four save requests per tick");
                    }
                    validateSaveSlot(schema::toJsonString(cmd.scope), std::string_view{cmd.slot});
                    schema::NativeSaveRequestLoad req;
                    req.kind = "load";
                    req.scope = cmd.scope;
                    req.slot = cmd.slot;
                    req.generation = static_cast<std::int64_t>(generation_);
                    req.tick = static_cast<std::int64_t>(tick_ + 1);
                    req.sequence = static_cast<std::int64_t>(hostRequests_.size());
                    req.omittedFields_.reset();
                    hostRequests_.emplace_back(std::move(req));
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandUi>) {
                    const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&typedDocument_);
                    const auto widgetKind = doc3d ? findUiWidgetKind(*doc3d, cmd.id) : std::nullopt;
                    if (!widgetKind.has_value()) {
                      throw Error("command_error", "Unknown UI widget", "ui/" + cmd.id);
                    }
                    UiWidgetOverride patch;
                    if (cmd.text.has_value()) {
                      if (*widgetKind != "text") {
                        throw Error("command_error", "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      patch.text = *cmd.text;
                    }
                    if (cmd.value.has_value()) {
                      if (*widgetKind != "bar") {
                        throw Error("command_error", "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      patch.value = *cmd.value;
                    }
                    if (cmd.max.has_value()) {
                      if (*widgetKind != "bar") {
                        throw Error("command_error", "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      patch.max = *cmd.max;
                    }
                    if (cmd.visible.has_value()) {
                      patch.visible = *cmd.visible;
                    }
                    if (!patch.empty()) {
                      if (isMultiplayer) {
                        if (const auto owner = ownerOfEntity(srcId);
                            owner.has_value() && roster_.contains(*owner)) {
                          mergeUiWidgetOverride(roster_[*owner].privateUiOverrides[cmd.id], patch);
                        } else {
                          mergeUiWidgetOverride(uiOverrides_[cmd.id], patch);
                        }
                      } else {
                        mergeUiWidgetOverride(uiOverrides_[cmd.id], patch);
                      }
                    }
                  } else if constexpr (std::is_same_v<
                                           T, schema::NativeGameScriptCommandEmitParticles>) {
                    schema::NativePresentationEventOption0 ev;
                    ev.generation = static_cast<std::int64_t>(generation_);
                    ev.tick = static_cast<std::int64_t>(tick_ + 1);
                    ev.id = std::to_string(tick_ + 1) + ":" + std::to_string(presentation_.size());
                    ev.entityId = cmd.entityId.value_or(srcId);
                    ev.presentationType = "emitter";
                    ev.kind = "particles";
                    ev.emitter = cmd.emitter;
                    ev.count = cmd.count;
                    ev.omittedFields_.reset();
                    presentation_.emplace_back(std::move(ev));
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandAudio> ||
                                       std::is_same_v<T, schema::NativeGame2dScriptCommandAudio>) {
                    schema::NativePresentationEventOption1 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = cmd.id.value_or(std::to_string(tick_ + 1) + ":" +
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
                        throw Error("resource_limit", "Continuing music limit exceeded");
                      }
                      music_.emplace_back(p);
                    }
                    presentation_.emplace_back(std::move(p));
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGameScriptCommandStopAudio>) {
                    schema::NativePresentationEventOption2 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = std::to_string(tick_ + 1) + ":" + std::to_string(presentation_.size());
                    p.entityId = srcId;
                    p.presentationType = "audio";
                    p.kind = "stop";
                    p.voiceId = cmd.voiceId;
                    p.omittedFields_.reset();
                    eraseMusicById(music_, cmd.voiceId);
                    presentation_.emplace_back(std::move(p));
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGameScriptCommandParticles> ||
                                       std::is_same_v<T,
                                                      schema::NativeGame2dScriptCommandParticles>) {
                    schema::NativePresentationEventOption3 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = std::to_string(tick_ + 1) + ":" + std::to_string(presentation_.size());
                    p.entityId = cmd.entityId.value_or(srcId);
                    p.presentationType = "particles";
                    p.kind = "emit";
                    p.count = cmd.count;
                    if (cmd.position.has_value()) {
                      p.position = *cmd.position;
                    }
                    p.omittedFields_.reset();
                    presentation_.emplace_back(std::move(p));
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandHealth>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isAlive(target)) {
                      throw Error("command_error", "Unknown health entity");
                    }
                    applyHealthDelta(registry_, target, cmd.amount);
                    entityViewDirty_ = true;
                  } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandQuery> ||
                                       std::is_same_v<T, schema::NativeGame2dScriptCommandQuery>) {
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
                      std::is_same_v<T, schema::NativeGameScriptCommandSetPosition> ||
                      std::is_same_v<T, schema::NativeGameScriptCommandSetVelocity> ||
                      std::is_same_v<T, schema::NativeGameScriptCommandApplyImpulse> ||
                      std::is_same_v<T, schema::NativeGame2dScriptCommandSetPosition> ||
                      std::is_same_v<T, schema::NativeGame2dScriptCommandSetVelocity>) {
                    auto copy = cmd;
                    if (!copy.entityId.has_value()) {
                      copy.entityId = srcId;
                    }
                    physics_->commandTyped(PhysicsCommand{std::move(copy)});
                    if (physicsMutated) {
                      *physicsMutated = true;
                    }
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGameScriptCommandSetVisual>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isAlive(target)) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    if (registry_.raw()
                            .any_of<schema::NativeGameBody, schema::NativeGameCollider,
                                    schema::NativeGameCharacter>(target)) {
                      throw Error("command_error",
                                  "3D visual rotation requires a nonphysical entity");
                    }
                    double norm = 0;
                    for (const auto value : cmd.rotation) {
                      norm += value * value;
                    }
                    if (std::abs(norm - 1.0) > 0.0001) {
                      throw Error("command_error", "Visual rotation quaternion must be normalized");
                    }
                    schema::NativeGame3dVisualOverride ov;
                    ov.rotation = cmd.rotation;
                    ov.omittedFields_.reset();
                    registry_.raw().emplace_or_replace<VisualOverride3D>(
                        target, VisualOverride3D{std::move(ov)});
                    entityViewDirty_ = true;
                  } else if constexpr (std::is_same_v<
                                           T, schema::NativeGame2dScriptCommandPlayAnimation>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isAlive(target)) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    if (!registry_.raw().all_of<schema::NativeGame2dEntitySprite>(target)) {
                      throw Error("command_error", "Unknown sprite entity");
                    }
                    const auto *animator =
                        registry_.raw().try_get<schema::NativeGame2dEntityAnimator>(target);
                    if (!animator || !animator->clips.has_value() ||
                        !animator->clips->contains(cmd.clip)) {
                      throw Error("command_error", "Unknown animation clip");
                    }
                    registry_.raw().emplace_or_replace<ActiveClip2D>(
                        target, ActiveClip2D{cmd.clip, tick_ + 1});
                    entityViewDirty_ = true;
                  } else if constexpr (std::is_same_v<T,
                                                      schema::NativeGame2dScriptCommandSetVisual>) {
                    const std::string &targetId = cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const entt::entity target = registry_.findById(targetId);
                    if (!registry_.isAlive(target)) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    if (!registry_.raw().all_of<schema::NativeGame2dEntitySprite>(target)) {
                      throw Error("command_error", "Unknown sprite entity");
                    }
                    auto &vo = registry_.raw().get_or_emplace<VisualOverride2D>(target);
                    mergeVisualOverride2D(vo.value, cmd.visual);
                    entityViewDirty_ = true;
                  } else {
                    throw Error("command_error", "Unsupported command");
                  }
                },
                dimCmd);
          },
          tc.command);
    };

    // Phase 6: post-physics onLateUpdate hooks (skipped with zero overhead when unused).
    if (willRunLateUpdate) {
      std::vector<entt::entity> lateEntities;
      {
        const auto view =
            registry_.raw().view<IdentityComponent, BehaviorRuntimeComponent, ImmutableAuthoredRef>(
                entt::exclude<PendingDestroyTag>);
        for (auto [entity, identity, brc, ref] : view.each()) {
          (void)identity;
          (void)brc;
          for (const auto &b : authoredBehaviorsOf(ref)) {
            const auto srcIt = sources_.find(b.scriptId);
            if (srcIt != sources_.end() && srcIt->second.program.hasOnLateUpdate) {
              lateEntities.push_back(entity);
              break;
            }
          }
        }
      }
      if (!lateEntities.empty()) {
        if (registry_.poolsDirty()) {
          std::sort(lateEntities.begin(), lateEntities.end(),
                    [this](entt::entity a, entt::entity b) {
                      return registry_.idOf(a) < registry_.idOf(b);
                    });
        }
        scriptCamera_ = resolveCameraAimTyped();
        if (isMultiplayer && !is2D_) {
          for (auto &[pid, rp] : resolvedPlayers) {
            if (const auto rIt = roster_.find(pid); rIt != roster_.end()) {
              rp.invocation.cameraAim = resolveCameraAimForPlayerTyped(rIt->second);
            }
          }
        }
        const auto lateView = ensureEntityView();
        const ScriptWorld lateWorld(lateView);
        std::vector<TaggedCommand> lateCommands;
        for (const entt::entity entity : lateEntities) {
          if (!registry_.isValid(entity)) {
            continue;
          }
          const auto *identity = registry_.raw().try_get<IdentityComponent>(entity);
          const auto *ref = registry_.raw().try_get<ImmutableAuthoredRef>(entity);
          if (!identity || !ref) {
            continue;
          }
          const std::string eid = identity->id;
          const ImmutableAuthoredRef authoredCopy = *ref;
          for (const auto &b : authoredBehaviorsOf(authoredCopy)) {
            const auto srcIt = sources_.find(b.scriptId);
            if (srcIt == sources_.end() || !srcIt->second.program.hasOnLateUpdate) {
              continue;
            }
            checkCancellation();
            scriptBudget.checkBudget();
            ScriptLifecycle life;
            life.lateUpdate = true;
            const auto [entityInput, playerCtx] = resolveEntityScriptArgs(eid);
            auto result = invokeTyped(entity, eid, b, *entityInput, lateWorld, life, playerCtx);
            appendScriptResultCommands(lateCommands, eid, result, &totalCommands);
          }
        }
        scriptBudget.checkBudget();
        bool latePhysicsMutated = false;
        for (const auto &c : lateCommands) {
          applyFlushCommand(c, &pendingDespawnRoots, lateView, &latePhysicsMutated);
        }
        if (latePhysicsMutated) {
          syncSpatialToRegistry();
        }
      }
    }
    measure(timings_.lateUpdateMs);

    auto markRootsPending = [&](std::vector<std::string> &roots) {
      for (const auto &rootId : roots) {
        const entt::entity root = registry_.findById(rootId);
        if (root != entt::null) {
          registry_.markPendingDestroy(root);
        }
      }
      roots.clear();
    };

    markRootsPending(pendingDespawnRoots);
    std::size_t flushRound = 0;
    while (registry_.hasPendingDestroys()) {
      if (flushRound >= SceneRegistry::kMaxDestroyFlushRounds) {
        throw Error("resource_limit", "Structural flush exceeded 16 rounds");
      }
      ++flushRound;

      const std::vector<entt::entity> toDestroy = registry_.collectCascadeDestroyOrder();
      if (toDestroy.empty()) {
        break;
      }

      // Phase 1: invoke onDestroy while the complete hierarchy is still intact and queryable.
      bool roundHasBehaviors = false;
      for (const entt::entity entity : toDestroy) {
        const auto eid = registry_.idOf(entity);
        if (destroyedThisTick.contains(std::string(eid))) {
          continue;
        }
        const auto *ref = registry_.raw().try_get<ImmutableAuthoredRef>(entity);
        if (!ref || !registry_.raw().all_of<BehaviorRuntimeComponent>(entity)) {
          continue;
        }
        for (const auto &b : authoredBehaviorsOf(*ref)) {
          const auto srcIt = sources_.find(b.scriptId);
          if (srcIt == sources_.end() || srcIt->second.program.hasOnDestroy) {
            roundHasBehaviors = true;
            break;
          }
        }
        if (roundHasBehaviors) {
          break;
        }
      }
      if (roundHasBehaviors) {
        const auto flushView = materializeAllEntities(/*includePendingDestroy=*/true);
        const ScriptWorld flushWorld(flushView);
        std::vector<TaggedCommand> flushCommands;
        for (const entt::entity entity : toDestroy) {
          if (!registry_.isAlive(entity)) {
            continue;
          }
          const auto *identity = registry_.raw().try_get<IdentityComponent>(entity);
          const auto *ref = registry_.raw().try_get<ImmutableAuthoredRef>(entity);
          if (!identity || !ref) {
            continue;
          }
          const std::string eid = identity->id;
          if (destroyedThisTick.contains(eid)) {
            continue;
          }
          const ImmutableAuthoredRef authoredCopy = *ref;
          const auto behaviors = authoredBehaviorsOf(authoredCopy);
          if (behaviors.empty()) {
            continue;
          }
          for (const auto &b : behaviors) {
            const auto srcIt = sources_.find(b.scriptId);
            if (srcIt != sources_.end() && !srcIt->second.program.hasOnDestroy) {
              continue;
            }
            checkCancellation();
            scriptBudget.checkBudget();
            ScriptLifecycle life;
            life.destroy = true;
            const auto [entityInput, playerCtx] = resolveEntityScriptArgs(eid);
            auto result = invokeTyped(entity, eid, b, *entityInput, flushWorld, life, playerCtx);
            appendScriptResultCommands(flushCommands, eid, result, &totalCommands);
          }
        }
        scriptBudget.checkBudget();
        bool flushPhysicsMutated = false;
        for (const auto &c : flushCommands) {
          applyFlushCommand(c, &pendingDespawnRoots, flushView, &flushPhysicsMutated);
        }
        if (flushPhysicsMutated) {
          syncSpatialToRegistry();
        }
      }

      // Phase 2: detach and destroy children before parents via SceneRegistry,
      // automatically releasing BehaviorRuntimeComponent state/timers/started.
      for (const entt::entity entity : toDestroy) {
        const auto eid = registry_.idOf(entity);
        if (!eid.empty()) {
          destroyedThisTick.emplace(eid);
          if (!angularVelocities_.empty()) {
            if (const auto avIt = angularVelocities_.find(eid); avIt != angularVelocities_.end()) {
              angularVelocities_.erase(avIt);
            }
          }
          if (!entityOwners_.empty()) {
            if (const auto ownIt = entityOwners_.find(eid); ownIt != entityOwners_.end()) {
              const PlayerId owner = ownIt->second;
              entityOwners_.erase(ownIt);
              if (const auto rIt = roster_.find(owner);
                  rIt != roster_.end() && rIt->second.controlledEntityId == eid) {
                rIt->second.controlledEntityId.clear();
              }
            }
          }
        }
      }
      registry_.flushDestroyedPhase2(toDestroy);
      markRootsPending(pendingDespawnRoots);
      structureChanged = true;
      entityViewDirty_ = true;
    }

    if (structureChanged) {
      for (const auto &spawned : preExpandedSpawns) {
        if (const auto &parentId = entityParentIdOf(spawned); parentId.has_value()) {
          if (destroyedThisTick.contains(*parentId)) {
            throw Error("command_error", "Spawned entity parent was despawned");
          }
        }
      }
      if (!preExpandedSpawns.empty()) {
        insertEntitiesIntoRegistry(preExpandedSpawns);
        for (const auto &spawned : preExpandedSpawns) {
          usedIds_.insert(entityIdOf(spawned));
        }
      }
      if (registry_.poolsDirty()) {
        registry_.syncPoolOrder();
      }
      entityViewDirty_ = true;
      physics_->reconcileTyped(ensureEntityView());
    } else if (registry_.poolsDirty()) {
      registry_.syncPoolOrder();
    }

    if (!transition.empty() && !leavingScene) {
      std::vector<entt::entity> survivingRoots;
      for (const entt::entity entity :
           registry_.raw().view<IdentityComponent>(entt::exclude<PendingDestroyTag>)) {
        if (registry_.parentOf(entity) == entt::null) {
          survivingRoots.push_back(entity);
        }
      }
      const auto outgoingOrder = registry_.collectSubtreeDestroyOrder(survivingRoots);
      const auto outgoingView = materializeAllEntities(/*includePendingDestroy=*/false);
      const ScriptWorld outgoingWorld(outgoingView);
      std::vector<TaggedCommand> outgoingCommands;
      for (const entt::entity entity : outgoingOrder) {
        if (!registry_.isValid(entity)) {
          continue;
        }
        const auto *identity = registry_.raw().try_get<IdentityComponent>(entity);
        const auto *ref = registry_.raw().try_get<ImmutableAuthoredRef>(entity);
        if (!identity || !ref) {
          continue;
        }
        const std::string eid = identity->id;
        if (destroyedThisTick.contains(eid)) {
          continue;
        }
        const ImmutableAuthoredRef authoredCopy = *ref;
        const auto behaviors = authoredBehaviorsOf(authoredCopy);
        if (behaviors.empty()) {
          continue;
        }
        for (const auto &b : behaviors) {
          const auto srcIt = sources_.find(b.scriptId);
          if (srcIt != sources_.end() && !srcIt->second.program.hasOnDestroy) {
            continue;
          }
          checkCancellation();
          scriptBudget.checkBudget();
          ScriptLifecycle life;
          life.destroy = true;
          const auto [entityInput, playerCtx] = resolveEntityScriptArgs(eid);
          auto result = invokeTyped(entity, eid, b, *entityInput, outgoingWorld, life, playerCtx);
          appendScriptResultCommands(outgoingCommands, eid, result, &totalCommands);
        }
      }
      for (const auto &c : outgoingCommands) {
        applyFlushCommand(c, nullptr, outgoingView);
      }
    }

    if (!transition.empty()) {
      openScene(transition);
      ++generation_;
      ++matchEpoch_;
      if (!roster_.empty()) {
        rebindRosterForCurrentScene();
      }
      schema::NativeGameEventOption3 enterEv;
      enterEv.kind = "sceneEnter";
      enterEv.sceneId = transition;
      enterEv.omittedFields_.reset();
      nextEvents.push_back(makeRuntimeEvent(std::move(enterEv)));
      presentation_.clear();
      checkCancellation();
    }

    if (nextEvents.size() > 1) {
      std::stable_sort(nextEvents.begin(), nextEvents.end(),
                       [](const RuntimeEvent &a, const RuntimeEvent &b) {
                         return compareRuntimeEvent(a, b) < 0;
                       });
    }
    if (nextEvents.size() > 4096) {
      throw Error("resource_limit", "Tick event limit exceeded");
    }
    events_ = std::move(nextEvents);
    if (!isMultiplayer) {
      previousInput_ = *singleInput;
    }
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
    measure(timings_.gameplayMs);

    const bool skipCosmetics = isMultiplayer && multiInput->headlessServerMode;
    auto presentation = baseFrameTyped(skipCosmetics, nullptr);
    if (particlePresentation_ && !skipCosmetics) {
      auto &frame3d = std::get<schema::NativeFrame3D>(presentation);
      particlePresentation_->stepTyped(frame3d, presentation_);
      frame3d.particles = particlePresentation_->frameTyped();
    }
    measure(timings_.presentationMs);
    if (recordTimings_) {
      timings_.totalMs =
          std::chrono::duration<double, std::milli>(Clock::now() - timingStart).count();
    }
    return presentation;
  } catch (...) {
    const bool fatalWatchdog = scripts_.watchdogTriggered();
    bool rollbackIncomplete = false;
    try {
      const CancellationRecoveryScope recovery;
      if (rb.hasFullCheckpoint) {
        restoreInternalCheckpoint(rb.fullCheckpoint);
        if (rb.savedOutputs) {
          hostRequests_ = std::move(rb.prevHostRequests);
          presentation_ = std::move(rb.prevPresentation);
        }
        if (rb.savedLogs) {
          logs_ = std::move(rb.prevLogs);
        }
      } else if (rb.committedPrePhysics) {
        // Post-commit state or physics was mutated without a full checkpoint.
        // Mark irrecoverable so snapshot()/frame() cannot expose partial state.
        rollbackIncomplete = true;
      } else {
        rng_ = rb.rng;
        cameraYawPitch_ = rb.cameraYawPitch;
        if (rb.hasMultiplayerState) {
          roster_ = std::move(rb.roster);
          entityOwners_ = std::move(rb.entityOwners);
          angularVelocities_ = std::move(rb.angularVelocities);
          pendingPlayerEvents_ = std::move(rb.pendingPlayerEvents);
          nextPlayerId_ = rb.nextPlayerId;
          matchEpoch_ = rb.matchEpoch;
          entityViewDirty_ = true;
        }
        if (rb.savedScriptState) {
          auto &raw = registry_.raw();
          for (auto &[entity, savedBrc] : rb.savedBehaviors) {
            if (registry_.isAlive(entity)) {
              raw.emplace_or_replace<BehaviorRuntimeComponent>(entity, std::move(savedBrc));
            }
          }
          removed_ = std::move(rb.removed);
        }
        if (rb.savedLogs) {
          logs_ = std::move(rb.prevLogs);
        }
      }
    } catch (...) {
      faulted_ = true;
      irrecoverable_ = true;
      throw Error("session_faulted", "Tick rollback failed");
    }
    faulted_ = true;
    if (fatalWatchdog || rollbackIncomplete) {
      irrecoverable_ = true;
    }
    throw;
  }
}

schema::NativeGameFixedCamera Session::resolveFirstPersonCameraForEntity3D(
    std::string_view targetId, const std::optional<std::pair<double, double>> &yawPitch) const {
  if (is2D_) {
    schema::NativeGameFixedCamera empty;
    empty.omittedFields_.set();
    return empty;
  }
  const auto fp = firstPersonCamera_.value_or(schema::NativeGameFirstPersonCamera{});
  const entt::entity target = registry_.findById(targetId);
  if (!registry_.isValid(target)) {
    throw Error("validation_error", "First-person camera target is unavailable",
                "/camera/targetId");
  }
  const auto &raw = registry_.raw();
  entt::entity cur = target;
  Vector3 position = raw.get<schema::NativeGameTransform>(cur).position;
  const auto *curAuthored = raw.get<ImmutableAuthoredRef>(cur).as3D();
  while (curAuthored && curAuthored->parentId.has_value() && !curAuthored->parentId->empty()) {
    const entt::entity parent = registry_.parentOf(cur);
    if (!registry_.isValid(parent)) {
      throw Error("validation_error", "First-person camera parent is unavailable",
                  "/camera/targetId");
    }
    cur = parent;
    curAuthored = raw.get<ImmutableAuthoredRef>(cur).as3D();
    const auto &transform = raw.get<schema::NativeGameTransform>(cur);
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
  const double yaw = yawPitch.has_value() ? yawPitch->first : fp.yaw;
  const double pitch = yawPitch.has_value() ? yawPitch->second : fp.pitch;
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

schema::NativeGameFixedCamera Session::resolveFixedCamera3D() const {
  if (is2D_) {
    schema::NativeGameFixedCamera empty;
    empty.omittedFields_.set();
    return empty;
  }
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDocument_);
  if (firstPersonCamera_.has_value()) {
    return resolveFirstPersonCameraForEntity3D(firstPersonCamera_->targetId, cameraYawPitch_);
  }
  if (doc3d.camera.has_value()) {
    if (const auto *fixed = std::get_if<schema::NativeGameFixedCamera>(&*doc3d.camera)) {
      return *fixed;
    }
  }
  schema::NativeGameFixedCamera empty;
  empty.omittedFields_.set();
  return empty;
}

Session::ViewerCameraResolution3D Session::resolveViewerCameraInput3D(
    const PlayerRosterEntry *viewer) const {
  ViewerCameraResolution3D out;
  if (is2D_) {
    out.fallbackCamera.omittedFields_.set();
    return out;
  }
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDocument_);
  for (const auto &scene : doc3d.scenes) {
    if (scene.id == sceneId_ && scene.activeCameraId.has_value()) {
      out.activeCameraId = *scene.activeCameraId;
      break;
    }
  }
  if (viewer && !viewer->controlledEntityId.empty()) {
    const entt::entity controlled = registry_.findById(viewer->controlledEntityId);
    if (registry_.isValid(controlled)) {
      const auto fp = firstPersonCamera_.value_or(schema::NativeGameFirstPersonCamera{});
      if (firstPersonCamera_.has_value()) {
        out.activeCameraId.clear();
        out.fallbackCamera =
            resolveFirstPersonCameraForEntity3D(viewer->controlledEntityId, viewer->cameraYawPitch);
        const double yaw = viewer->cameraYawPitch.has_value() ? viewer->cameraYawPitch->first : fp.yaw;
        const double pitch =
            viewer->cameraYawPitch.has_value() ? viewer->cameraYawPitch->second : fp.pitch;
        out.explicitFirstPersonYawPitch = std::pair<double, double>{yaw, pitch};
      } else if (const auto camEntId = findEntityCamera3D(controlled); camEntId.has_value()) {
        out.activeCameraId = *camEntId;
        out.fallbackCamera.omittedFields_.set();
        out.applyViewerYawPitchAfterResolve = viewer->cameraYawPitch.has_value();
      } else {
        out.activeCameraId.clear();
        out.fallbackCamera =
            resolveFirstPersonCameraForEntity3D(viewer->controlledEntityId, viewer->cameraYawPitch);
        const double yaw = viewer->cameraYawPitch.has_value() ? viewer->cameraYawPitch->first : fp.yaw;
        const double pitch =
            viewer->cameraYawPitch.has_value() ? viewer->cameraYawPitch->second : fp.pitch;
        out.explicitFirstPersonYawPitch = std::pair<double, double>{yaw, pitch};
      }
      return out;
    }
  }
  if (out.activeCameraId.empty()) {
    out.fallbackCamera = resolveFixedCamera3D();
    if (firstPersonCamera_.has_value()) {
      const double yaw =
          cameraYawPitch_.has_value() ? cameraYawPitch_->first : firstPersonCamera_->yaw;
      const double pitch =
          cameraYawPitch_.has_value() ? cameraYawPitch_->second : firstPersonCamera_->pitch;
      out.explicitFirstPersonYawPitch = std::pair<double, double>{yaw, pitch};
    }
  } else {
    out.fallbackCamera.omittedFields_.set();
  }
  return out;
}

ScriptCameraAim Session::resolveCameraAimForPlayerTyped(const PlayerRosterEntry &entry) const {
  if (is2D_ || entry.controlledEntityId.empty()) {
    return resolveCameraAimTyped();
  }
  const auto res = resolveViewerCameraInput3D(&entry);
  schema::NativeGameFixedCamera cam = res.fallbackCamera;
  std::optional<std::pair<double, double>> explicitYawPitch = res.explicitFirstPersonYawPitch;

  if (!res.activeCameraId.empty()) {
    std::vector<RuntimeEntity3D> entities3d;
    entities3d.reserve(registry_.liveCount());
    for (const entt::entity entity :
         registry_.raw().view<IdentityComponent>(entt::exclude<PendingDestroyTag>)) {
      entities3d.push_back(materializeEntity3D(entity));
    }
    if (registry_.poolsDirty()) {
      std::sort(entities3d.begin(), entities3d.end(),
                [](const RuntimeEntity3D &a, const RuntimeEntity3D &b) {
                  return a.authored.id < b.authored.id;
                });
    }
    cam = resolveVisualHierarchy3DTyped(entities3d, res.fallbackCamera, res.activeCameraId).camera;
    if (res.applyViewerYawPitchAfterResolve && entry.cameraYawPitch.has_value()) {
      const double yaw = entry.cameraYawPitch->first;
      const double pitch = entry.cameraYawPitch->second;
      const Vector3 forward{-std::sin(yaw) * std::cos(pitch), std::sin(pitch),
                            -std::cos(yaw) * std::cos(pitch)};
      for (std::size_t axis = 0; axis < 3; ++axis) {
        cam.target[axis] = cam.position[axis] + forward[axis];
      }
      explicitYawPitch = entry.cameraYawPitch;
    }
  }

  ScriptCameraAim aim;
  aim.valid = true;
  aim.position = cam.position;
  aim.target = cam.target;
  aim.up = cam.up.value_or(Vec3{0.0, 1.0, 0.0});
  aim.fov = cam.fov;
  aim.near = cam.near.value_or(0.05);
  aim.far = cam.far.value_or(10000.0);
  if (explicitYawPitch.has_value()) {
    const double yaw = explicitYawPitch->first;
    const double pitch = explicitYawPitch->second;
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
      for (auto &axis : forward) {
        axis *= invLen;
      }
    } else {
      forward = {0.0, 0.0, -1.0};
    }
    aim.forward = forward;
    aim.yaw = std::atan2(-forward[0], -forward[2]);
    aim.pitch = std::asin(std::clamp(forward[1], -1.0, 1.0));
  }
  return aim;
}

ScriptCameraAim Session::resolveCameraAimTyped() const {
  if (is2D_) {
    return ScriptCameraAim{};
  }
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
    entities3d.reserve(registry_.liveCount());
    for (const entt::entity entity :
         registry_.raw().view<IdentityComponent>(entt::exclude<PendingDestroyTag>)) {
      entities3d.push_back(materializeEntity3D(entity));
    }
    if (registry_.poolsDirty()) {
      std::sort(entities3d.begin(), entities3d.end(),
                [](const RuntimeEntity3D &a, const RuntimeEntity3D &b) {
                  return a.authored.id < b.authored.id;
                });
    }
    schema::NativeGameFixedCamera emptyFallback;
    emptyFallback.omittedFields_.set();
    const auto resolved =
        resolveVisualHierarchy3DTyped(entities3d, emptyFallback, activeCameraId).camera;
    Vector3 forward;
    double lengthSquared = 0.0;
    for (std::size_t axis = 0; axis < 3; ++axis) {
      forward[axis] = resolved.target[axis] - resolved.position[axis];
      lengthSquared += forward[axis] * forward[axis];
    }
    if (lengthSquared > 0.0) {
      const double invLen = 1.0 / std::sqrt(lengthSquared);
      for (auto &axis : forward) {
        axis *= invLen;
      }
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
    const double yaw =
        cameraYawPitch_.has_value() ? cameraYawPitch_->first : firstPersonCamera_->yaw;
    const double pitch =
        cameraYawPitch_.has_value() ? cameraYawPitch_->second : firstPersonCamera_->pitch;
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
      for (auto &axis : forward) {
        axis *= invLen;
      }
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
  auto result = baseFrameTyped(/*skipCosmetics=*/false, nullptr);
  if (particlePresentation_) {
    std::get<schema::NativeFrame3D>(result).particles = particlePresentation_->frameTyped();
  }
  return result;
}

schema::NativeFrame Session::frameForPlayerTyped(PlayerId viewer) const {
  requireRecoverable();
  const auto it = roster_.find(viewer);
  if (it == roster_.end()) {
    throw Error("validation_error", "Unknown viewer player id", "viewer");
  }
  auto result = baseFrameTyped(/*skipCosmetics=*/false, &it->second);
  if (particlePresentation_) {
    std::get<schema::NativeFrame3D>(result).particles = particlePresentation_->frameTyped();
  }
  return result;
}

Json Session::frame() const { return schema::toJson(frameTyped()); }

schema::NativeFrame Session::baseFrameTyped(bool skipCosmetics,
                                            const PlayerRosterEntry *viewer) const {
  const auto &raw = registry_.raw();
  std::map<std::string, std::int64_t> authoredOrder;
  for (const auto &[k, v] : authoredOrderSeed_) {
    authoredOrder.emplace_hint(authoredOrder.end(), k, static_cast<std::int64_t>(v));
  }
  std::size_t nextOrder = (is2D_ ? 128 : 0) + authoredOrder.size();
  for (auto [entity, identity] :
       raw.view<IdentityComponent>(entt::exclude<PendingDestroyTag>).each()) {
    (void)entity;
    if (!authoredOrder.contains(identity.id)) {
      authoredOrder.emplace(identity.id, static_cast<std::int64_t>(nextOrder++));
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
    bool resolvedViewerHealth = false;
    if (viewer && !viewer->controlledEntityId.empty()) {
      const entt::entity target = registry_.findById(viewer->controlledEntityId);
      if (registry_.isValid(target)) {
        const auto *gp = raw.try_get<schema::NativeGameGameplay>(target);
        health = gp ? gp->health : 100.0;
        resolvedViewerHealth = true;
      }
    }
    if (!resolvedViewerHealth) {
      const auto healthTarget = doc2d.healthEntityId.value_or(std::string{});
      if (!healthTarget.empty()) {
        const entt::entity target = registry_.findById(healthTarget);
        if (registry_.isValid(target)) {
          const auto *gp = raw.try_get<schema::NativeGameGameplay>(target);
          health = gp ? gp->health : 100.0;
        }
      } else {
        for (auto [entity, identity, body] :
             raw.view<IdentityComponent, schema::NativeGame2dEntityBody2d>(
                    entt::exclude<PendingDestroyTag>)
                 .each()) {
          (void)identity;
          (void)body;
          const auto *gp = raw.try_get<schema::NativeGameGameplay>(entity);
          health = gp ? gp->health : 100.0;
          break;
        }
      }
    }

    schema::NativeFrame2DLighting lighting =
        doc2d.lighting.has_value()
            ? schema::NativeFrame2DLighting{*doc2d.lighting}
            : schema::NativeFrame2DLighting{schema::NativeFrame2DLightingOption1{}};
    std::vector<schema::NativeGame2dSceneBackgroundsItem> backgrounds = doc2d.backgrounds;
    for (const auto &scene : doc2d.scenes) {
      if (scene.id == sceneId_) {
        if (scene.lighting.has_value()) {
          lighting = *scene.lighting;
        }
        if (scene.backgrounds.has_value()) {
          backgrounds = *scene.backgrounds;
        }
        break;
      }
    }

    bool hasHierarchy = false;
    for (auto [entity, h] : raw.view<HierarchyComponent>(entt::exclude<PendingDestroyTag>).each()) {
      (void)entity;
      if (h.depth > 0) {
        hasHierarchy = true;
        break;
      }
    }

    auto localTransform2D = [&](entt::entity entity) {
      schema::NativeGame2dTransform local = raw.get<schema::NativeGame2dTransform>(entity);
      if (const auto *vo = raw.try_get<VisualOverride2D>(entity)) {
        if (vo->value.rotation.has_value()) {
          local.rotation = *vo->value.rotation;
        }
        if (vo->value.scaleX.has_value()) {
          local.scaleX = *vo->value.scaleX;
        }
        if (vo->value.scaleY.has_value()) {
          local.scaleY = *vo->value.scaleY;
        }
      }
      local.omittedFields_.reset();
      return local;
    };

    std::map<std::string, schema::NativeGame2dTransform> worldTransforms;
    if (hasHierarchy) {
      std::unordered_map<entt::entity, schema::NativeGame2dTransform> resolvedMap;
      resolvedMap.reserve(registry_.liveCount());
      std::vector<entt::entity> chain;
      const std::size_t maxDepth = registry_.liveCount();
      for (const entt::entity entity :
           raw.view<IdentityComponent>(entt::exclude<PendingDestroyTag>)) {
        if (resolvedMap.contains(entity)) {
          continue;
        }
        chain.clear();
        entt::entity cur = entity;
        while (cur != entt::null && !resolvedMap.contains(cur)) {
          if (chain.size() >= maxDepth) {
            throw Error("render", "Invalid 2D parent hierarchy");
          }
          chain.push_back(cur);
          const auto *a = raw.get<ImmutableAuthoredRef>(cur).as2D();
          if (a && a->parentId.has_value() && !a->parentId->empty()) {
            const entt::entity parent = registry_.parentOf(cur);
            if (!registry_.isValid(parent)) {
              throw Error("render", "Invalid 2D parent hierarchy");
            }
            cur = parent;
          } else {
            cur = entt::null;
          }
        }
        while (!chain.empty()) {
          const entt::entity curEntity = chain.back();
          chain.pop_back();
          schema::NativeGame2dTransform local = localTransform2D(curEntity);
          const entt::entity parent = registry_.parentOf(curEntity);
          if (parent != entt::null) {
            const auto &p = resolvedMap.at(parent);
            const double angle = p.rotation;
            const double x = local.x * p.scaleX;
            const double y = local.y * p.scaleY;
            local.x = p.x + std::cos(angle) * x - std::sin(angle) * y;
            local.y = p.y + std::sin(angle) * x + std::cos(angle) * y;
            local.rotation = angle + local.rotation;
            local.scaleX = p.scaleX * local.scaleX;
            local.scaleY = p.scaleY * local.scaleY;
          }
          resolvedMap.emplace(curEntity, std::move(local));
        }
      }
      for (auto [entity, identity] :
           raw.view<IdentityComponent>(entt::exclude<PendingDestroyTag>).each()) {
        worldTransforms.emplace_hint(worldTransforms.end(), identity.id, resolvedMap.at(entity));
      }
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
    shownEntities.reserve(registry_.liveCount());
    for (const entt::entity entity :
         raw.view<IdentityComponent>(entt::exclude<PendingDestroyTag>)) {
      const auto &ref = raw.get<ImmutableAuthoredRef>(entity);
      const auto &a = *ref.as2D();
      const auto &meta = raw.get<LifecycleMetaComponent>(entity);
      const auto &tr = raw.get<schema::NativeGame2dTransform>(entity);
      const auto *gp = raw.try_get<schema::NativeGameGameplay>(entity);
      const auto *ps = raw.try_get<PhysicsState2D>(entity);
      const auto *vo = raw.try_get<VisualOverride2D>(entity);
      const auto *ac = raw.try_get<ActiveClip2D>(entity);

      if (!hasHierarchy) {
        if (a.parentId.has_value() && !a.parentId->empty()) {
          throw Error("render", "Invalid 2D parent hierarchy");
        }
        worldTransforms.emplace_hint(worldTransforms.end(), a.id, localTransform2D(entity));
      }

      schema::NativeFrameEntity2D fe;
      fe.id = a.id;
      fe.name = a.name;
      fe.parentId = a.parentId;
      fe.prefabId = a.prefabId;
      fe.prefabOverrides = a.prefabOverrides;
      fe.transform = tr;
      fe.body2d = a.body2d;
      fe.collider2d = a.collider2d;
      fe.sprite = a.sprite;
      fe.animator = a.animator;
      fe.tilemap = a.tilemap;
      fe.camera2d = a.camera2d;
      fe.light2d = a.light2d;
      if (gp) {
        fe.gameplay = *gp;
      }
      fe.playerSpawn = a.playerSpawn;
      fe.replication = a.replication;
      fe.props = a.props;
      fe.assetIds = a.assetIds;
      fe.behaviors = a.behaviors;
      fe.omittedFields_ = a.omittedFields_;
      if (meta.transformWritten) {
        fe.omittedFields_.reset(schema::NativeGame2dEntity::kOmitted_transform);
      }
      if (meta.spawnTick != 0) {
        fe.spawnTick = static_cast<std::int64_t>(meta.spawnTick);
      }
      if (meta.runtimeAge != 0) {
        fe.runtimeAge = static_cast<std::int64_t>(meta.runtimeAge);
      }
      if (ps) {
        fe.velocity = ps->velocity;
        fe.touching = ps->touching;
        if (ps->touching.has_value()) {
          fe.grounded = ps->touching->down;
        }
      }
      if (ac) {
        fe.animation = ac->clip;
        fe.animationTick = static_cast<std::int64_t>(ac->animationTick);
      }
      if (vo) {
        fe.visualOverride = vo->value;
      }

      if (fe.animator.has_value() && fe.sprite.has_value()) {
        const std::vector<schema::NativeGame2dEntitySpriteFrame> *framesPtr = &fe.animator->frames;
        std::uint64_t ticksPerFrame = static_cast<std::uint64_t>(fe.animator->ticksPerFrame);
        bool loop = fe.animator->loop;
        if (ac && fe.animator->clips.has_value()) {
          const auto &clip = fe.animator->clips->at(ac->clip);
          framesPtr = &clip.frames;
          ticksPerFrame = static_cast<std::uint64_t>(clip.ticksPerFrame);
          loop = clip.loop;
        }
        if (!framesPtr->empty() && ticksPerFrame > 0) {
          const auto baseTick = ac ? ac->animationTick : meta.spawnTick;
          const auto age = tick_ - std::min(tick_, baseTick);
          const auto index = age / ticksPerFrame;
          const auto frameIdx = loop ? (index % framesPtr->size())
                                     : std::min<std::uint64_t>(index, framesPtr->size() - 1);
          fe.sprite->frame = (*framesPtr)[frameIdx];
        }
      }
      if (fe.sprite.has_value()) {
        if (fe.sprite->faceMotion.has_value() && ps && ps->velocity.has_value()) {
          const double vx = ps->velocity->x;
          const bool facesLeft =
              *fe.sprite->faceMotion == schema::NativeGame2dEntitySpriteFaceMotion::Left;
          if (vx != 0.0) {
            fe.sprite->flipX = ((vx < 0.0) != facesLeft) || fe.sprite->flipX.value_or(false);
          }
        }
        if (vo) {
          const auto &ov = vo->value;
          if (ov.frame.has_value()) {
            fe.sprite->frame = *ov.frame;
          }
          if (ov.tint.has_value()) {
            fe.sprite->tint = *ov.tint;
          }
          if (ov.opacity.has_value()) {
            fe.sprite->opacity = ov.opacity;
          }
          if (ov.flipX.has_value()) {
            fe.sprite->flipX = ov.flipX;
          }
        }
      }
      if (!selectedCamera && a.camera2d.has_value()) {
        selectedCamera = true;
        camera.zoom = a.camera2d->zoom;
        camera.width = a.camera2d->width;
        camera.height = a.camera2d->height;
        camera.x = tr.x;
        camera.y = tr.y;
        for (entt::entity p = registry_.parentOf(entity); registry_.isValid(p);
             p = registry_.parentOf(p)) {
          const auto &ptr = raw.get<schema::NativeGame2dTransform>(p);
          camera.x += ptr.x;
          camera.y += ptr.y;
        }
      }
      shownEntities.push_back(std::move(fe));
    }

    if (viewer && !viewer->controlledEntityId.empty()) {
      const entt::entity controlled = registry_.findById(viewer->controlledEntityId);
      if (registry_.isValid(controlled)) {
        entt::entity camEntity = controlled;
        const auto *camComp = raw.try_get<schema::NativeGame2dEntityCamera2d>(controlled);
        if (!camComp) {
          std::vector<entt::entity> childCams;
          for (const entt::entity child : registry_.childrenOf(controlled)) {
            if (registry_.isValid(child) &&
                raw.all_of<schema::NativeGame2dEntityCamera2d>(child)) {
              childCams.push_back(child);
            }
          }
          if (!childCams.empty()) {
            std::sort(childCams.begin(), childCams.end(), [this](entt::entity a, entt::entity b) {
              return registry_.idOf(a) < registry_.idOf(b);
            });
            camEntity = childCams.front();
            camComp = raw.try_get<schema::NativeGame2dEntityCamera2d>(camEntity);
          }
        }
        if (camComp) {
          camera.zoom = camComp->zoom;
          camera.width = camComp->width;
          camera.height = camComp->height;
        }
        const auto &camTr = raw.get<schema::NativeGame2dTransform>(camEntity);
        camera.x = camTr.x;
        camera.y = camTr.y;
        for (entt::entity p = registry_.parentOf(camEntity); registry_.isValid(p);
             p = registry_.parentOf(p)) {
          const auto &ptr = raw.get<schema::NativeGame2dTransform>(p);
          camera.x += ptr.x;
          camera.y += ptr.y;
        }
      }
    }

    schema::NativeFrame2D frame;
    frame.tick = static_cast<std::int64_t>(tick_);
    frame.generation = static_cast<std::int64_t>(generation_);
    frame.sceneId = sceneId_;
    frame.dimension = "2d";
    frame.entities = std::move(shownEntities);
    frame.events = materializeNativeEvents(events_);
    frame.presentationEvents = presentation_;
    frame.hostRequests = hostRequests_;
    frame.queryResults = std::move(frameQueries);
    frame.music = music_;
    frame.score = viewer ? (score_ + viewer->playerScore) : score_;
    frame.health = health;
    frame.logs = logs_;
    frame.camera = std::move(camera);
    frame.lighting = std::move(lighting);
    frame.backgrounds = std::move(backgrounds);
    if (!skipCosmetics) {
      frame.hud = doc2d.hud;
      applyUiOverridesToHud(frame.hud, uiOverrides_);
      if (viewer && !viewer->privateUiOverrides.empty()) {
        applyUiOverridesToHud(frame.hud, viewer->privateUiOverrides);
      }
    }
    frame.authoredOrder = std::move(authoredOrder);
    frame.worldTransforms = std::move(worldTransforms);
    frame.omittedFields_.reset();
    return frame;
  }

  // 3D frame construction
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDocument_);
  double health = 100.0;
  bool resolvedViewerHealth3d = false;
  if (viewer && !viewer->controlledEntityId.empty()) {
    const entt::entity target = registry_.findById(viewer->controlledEntityId);
    if (registry_.isValid(target)) {
      const auto *gp = raw.try_get<schema::NativeGameGameplay>(target);
      health = gp ? gp->health : 100.0;
      resolvedViewerHealth3d = true;
    }
  }
  if (!resolvedViewerHealth3d) {
    for (auto [entity, identity, character] :
         raw.view<IdentityComponent, schema::NativeGameCharacter>(entt::exclude<PendingDestroyTag>)
             .each()) {
      (void)identity;
      (void)character;
      const auto *gp = raw.try_get<schema::NativeGameGameplay>(entity);
      health = gp ? gp->health : 100.0;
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
  const auto viewerCam = resolveViewerCameraInput3D(viewer);
  const std::string &activeCameraId = viewerCam.activeCameraId;
  const schema::NativeGameFixedCamera &fallbackCamera = viewerCam.fallbackCamera;
  const bool applyViewerYawPitchAfterResolve = viewerCam.applyViewerYawPitchAfterResolve;

  std::vector<RuntimeEntity3D> entities3d;
  entities3d.reserve(registry_.liveCount());
  for (const entt::entity entity : raw.view<IdentityComponent>(entt::exclude<PendingDestroyTag>)) {
    entities3d.push_back(materializeEntity3D(entity));
  }
  if (registry_.poolsDirty()) {
    std::sort(entities3d.begin(), entities3d.end(),
              [](const RuntimeEntity3D &a, const RuntimeEntity3D &b) {
                return a.authored.id < b.authored.id;
              });
  }
  auto resolved = resolveVisualHierarchy3DTyped(entities3d, fallbackCamera, activeCameraId);
  if (applyViewerYawPitchAfterResolve && viewer && viewer->cameraYawPitch.has_value()) {
    const double yaw = viewer->cameraYawPitch->first;
    const double pitch = viewer->cameraYawPitch->second;
    const Vector3 forward{-std::sin(yaw) * std::cos(pitch), std::sin(pitch),
                          -std::cos(yaw) * std::cos(pitch)};
    for (std::size_t axis = 0; axis < 3; ++axis) {
      resolved.camera.target[axis] = resolved.camera.position[axis] + forward[axis];
    }
  }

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
                m.animationTime = static_cast<double>(tick_ - std::min(tick_, e3d.spawnTick)) /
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
    fe.playerSpawn = a.playerSpawn;
    fe.replication = a.replication;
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
  frame.events = materializeNativeEvents(events_);
  frame.presentationEvents = presentation_;
  frame.hostRequests = hostRequests_;
  frame.queryResults = std::move(frameQueries);
  frame.music = music_;
  frame.score = viewer ? (score_ + viewer->playerScore) : score_;
  frame.health = health;
  frame.logs = logs_;
  frame.camera = std::move(resolved.camera);
  frame.lighting = schema::NativeFrame3DLighting{};
  frame.backgrounds = {};
  if (!skipCosmetics) {
    frame.hud = doc3d.hud;
    applyUiOverridesToHud(frame.hud, uiOverrides_);
    if (viewer && !viewer->privateUiOverrides.empty()) {
      applyUiOverridesToHud(frame.hud, viewer->privateUiOverrides);
    }
  }
  if (activeScene && activeScene->environment.has_value()) {
    frame.environment = activeScene->environment;
  }
  if (doc3d.presentation.has_value()) {
    frame.presentation = doc3d.presentation;
  }
  if (!skipCosmetics && doc3d.ui.has_value()) {
    schema::NativeGameUiFrame uiFrame;
    uiFrame.safeArea = doc3d.ui->safeArea.value_or(true);
    uiFrame.focusNavigation = false;
    uiFrame.nodes = doc3d.ui->nodes;
    applyUiOverridesToFrame3D(uiFrame, uiOverrides_);
    if (viewer && !viewer->privateUiOverrides.empty()) {
      applyUiOverridesToFrame3D(uiFrame, viewer->privateUiOverrides);
    }
    uiFrame.omittedFields_.reset();
    frame.ui = std::move(uiFrame);
  }
  frame.authoredOrder = std::move(authoredOrder);
  frame.worldTransforms = std::move(resolved.worldTransforms);
  frame.omittedFields_.reset();
  return frame;
}

Json Session::timings() const {
  if (!timings_.recorded) {
    return Json::object();
  }
  return {
      {"inputMs", timings_.inputMs},
      {"checkpointMs", timings_.checkpointMs},
      {"scriptsMs", timings_.scriptsMs},
      {"commandsMs", timings_.commandsMs},
      {"physicsMs", timings_.physicsMs},
      {"spatialSyncMs", timings_.spatialSyncMs},
      {"lateUpdateMs", timings_.lateUpdateMs},
      {"gameplayMs", timings_.gameplayMs},
      {"presentationMs", timings_.presentationMs},
      {"totalMs", timings_.totalMs},
  };
}

SessionInspection Session::inspectTyped() const {
  SessionInspection out;
  out.tick = tick_;
  out.generation = generation_;
  out.sceneId = sceneId_;
  out.entities = registry_.liveCount();
  out.score = score_;
  out.faulted = faulted_;
  out.irrecoverable = irrecoverable_;
  out.dimension = is2D_ ? "2d" : "3d";
  return out;
}

Json Session::inspect() const {
  const auto info = inspectTyped();
  return Json{
      {"tick", info.tick},
      {"generation", info.generation},
      {"sceneId", info.sceneId},
      {"entities", info.entities},
      {"score", info.score},
      {"faulted", info.faulted},
      {"irrecoverable", info.irrecoverable},
      {"dimension", info.dimension},
  };
}

Session::InternalCheckpoint Session::captureInternalCheckpoint() const {
  InternalCheckpoint cp;
  cp.tick = tick_;
  cp.generation = generation_;
  cp.rngState = rng_;
  cp.seed = seed_;
  cp.sceneId = sceneId_;
  cp.registry = registry_.cloneMutable();
  cp.contacts = contacts_;
  cp.queries = queries_;
  cp.previousInput = previousInput_;
  cp.removed = removed_;
  cp.score = score_;
  cp.usedIds = usedIds_;
  cp.physics = physics_->snapshotTyped();
  cp.cameraYawPitch = cameraYawPitch_;
  cp.uiOverrides = uiOverrides_;
  if (particlePresentation_) {
    cp.particlePresentation = particlePresentation_->snapshotTyped();
  }
  cp.events = events_;
  cp.music = music_;
  cp.roster = roster_;
  cp.entityOwners = entityOwners_;
  cp.angularVelocities = angularVelocities_;
  cp.nextPlayerId = nextPlayerId_;
  cp.matchEpoch = matchEpoch_;
  cp.pendingPlayerEvents = pendingPlayerEvents_;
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
  snap.entities = materializeAllEntities(/*includePendingDestroy=*/false);
  for (auto [entity, identity, brc] :
       registry_.raw()
           .view<IdentityComponent, BehaviorRuntimeComponent>(entt::exclude<PendingDestroyTag>)
           .each()) {
    (void)entity;
    for (const auto &[bid, inst] : brc.behaviors) {
      const auto key = behaviorKey(identity.id, bid);
      snap.states.emplace(key, inst.toOpaqueState());
      snap.timers.emplace(key, inst.timers);
      snap.started.emplace(key, inst.started);
    }
  }
  snap.events = materializeNativeEvents(events_);
  snap.contacts = contacts_;
  snap.queries = queries_;
  snap.previousInput = previousInput_;
  snap.removed = removed_;
  snap.music = music_;
  snap.score = score_;
  snap.usedIds = usedIds_;
  snap.physics = physics_->snapshotTyped();
  snap.cameraYawPitch = cameraYawPitch_;
  snap.uiOverrides = uiOverrides_;
  if (particlePresentation_) {
    snap.particlePresentation = particlePresentation_->snapshotTyped();
  }
  snap.roster = roster_;
  for (const auto &[eid, owner] : entityOwners_) {
    snap.entityOwners.emplace(eid, owner);
  }
  snap.nextPlayerId = nextPlayerId_;
  snap.matchEpoch = matchEpoch_;
  snap.pendingPlayerEvents = pendingPlayerEvents_;
  return snap;
}

Json Session::captureCheckpoint() const {
  Json entities = Json::array();
  for (const auto &e : materializeAllEntities(/*includePendingDestroy=*/false)) {
    entities.push_back(serializeRuntimeEntityForSnapshot(e));
  }
  Json states = Json::object();
  Json timers = Json::object();
  Json started = Json::object();
  for (auto [entity, identity, brc] :
       registry_.raw()
           .view<IdentityComponent, BehaviorRuntimeComponent>(entt::exclude<PendingDestroyTag>)
           .each()) {
    (void)entity;
    for (const auto &[bid, inst] : brc.behaviors) {
      const auto key = behaviorKey(identity.id, bid);
      states[key] = schema::toJson(inst.toOpaqueState());
      Json arr = Json::array();
      for (const auto &t : inst.timers) {
        arr.push_back(boundary::timerEntryToJson(t));
      }
      timers[key] = std::move(arr);
      started[key] = inst.started;
    }
  }
  Json events = Json::array();
  for (const auto &ev : events_) {
    events.push_back(schema::toJson(materializeNativeEvent(ev)));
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
    cameraState = {{"yaw", cameraYawPitch_->first}, {"pitch", cameraYawPitch_->second}};
  }
  Json uiOverrides = Json::object();
  for (const auto &[wid, ov] : uiOverrides_) {
    if (ov.empty()) {
      continue;
    }
    Json obj = Json::object();
    if (ov.text.has_value()) {
      obj["text"] = *ov.text;
    }
    if (ov.value.has_value()) {
      obj["value"] = *ov.value;
    }
    if (ov.max.has_value()) {
      obj["max"] = *ov.max;
    }
    if (ov.visible.has_value()) {
      obj["visible"] = *ov.visible;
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
  if (!roster_.empty() || !entityOwners_.empty() || !pendingPlayerEvents_.empty() ||
      nextPlayerId_ != 1 || matchEpoch_ != 1) {
    Json rosterArr = Json::array();
    for (const auto &[pid, entry] : roster_) {
      (void)pid;
      rosterArr.push_back(boundary::playerRosterEntryToJson(entry));
    }
    Json ownersObj = Json::object();
    for (const auto &[eid, owner] : entityOwners_) {
      ownersObj[eid] = owner;
    }
    Json pendingArr = Json::array();
    for (const auto &pev : pendingPlayerEvents_) {
      pendingArr.push_back(boundary::playerLifecycleEventToJson(pev));
    }
    result["multiplayer"] = {
        {"roster", std::move(rosterArr)},
        {"entityOwners", std::move(ownersObj)},
        {"nextPlayerId", nextPlayerId_},
        {"matchEpoch", matchEpoch_},
        {"pendingPlayerEvents", std::move(pendingArr)},
    };
  }
  return result;
}

Json Session::snapshot() const {
  requireRecoverable();
  auto result = captureCheckpoint();
  result["build"] = Build;
  Json docJson = schema::toJson(typedDocument_);
  if (documentDigest_.empty()) {
    documentDigest_ = digest(docJson.dump());
    manifestDigest_ =
        digest((docJson.contains("assets") ? docJson.at("assets") : Json::array()).dump());
  }
  result["document"] = std::move(docJson);
  result["documentDigest"] = documentDigest_;
  result["assetManifestDigest"] = manifestDigest_;
  result["restoreScope"] = "same-session";
  result["authentication"] = authenticate(snapshotKey_, result);
  return result;
}

void Session::restoreInternalCheckpoint(InternalCheckpoint &cp) {
  seed_ = cp.seed;
  usedIds_ = std::move(cp.usedIds);
  sceneId_ = std::move(cp.sceneId);
  if (authoredOrderSceneId_ != sceneId_) {
    cacheAuthoredOrder(sceneId_, resolvePrefabsTyped(typedDocument_, sceneId_));
  }
  if (!cp.registry.has_value()) {
    throw Error("session_faulted", "Missing checkpoint registry");
  }
  registry_ = std::move(*cp.registry);
  entityViewDirty_ = true;
  createSpatialWorld(/*installAuthoredJoints=*/false);
  physics_->restoreTyped(cp.physics);
  tick_ = cp.tick;
  generation_ = cp.generation;
  rng_ = cp.rngState;
  events_ = std::move(cp.events);
  contacts_ = std::move(cp.contacts);
  queries_ = std::move(cp.queries);
  previousInput_ = std::move(cp.previousInput);
  cameraYawPitch_ = cp.cameraYawPitch;
  removed_ = std::move(cp.removed);
  score_ = cp.score;
  uiOverrides_ = std::move(cp.uiOverrides);
  if (particlePresentation_ && cp.particlePresentation.has_value()) {
    particlePresentation_->restoreTyped(*cp.particlePresentation);
  }
  music_ = std::move(cp.music);
  roster_ = std::move(cp.roster);
  entityOwners_ = std::move(cp.entityOwners);
  angularVelocities_ = std::move(cp.angularVelocities);
  nextPlayerId_ = cp.nextPlayerId;
  matchEpoch_ = cp.matchEpoch;
  pendingPlayerEvents_ = std::move(cp.pendingPlayerEvents);
  entityViewDirty_ = true;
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
  registry_ = SceneRegistry(is2D_ ? SceneDimension::Dim2D : SceneDimension::Dim3D);
  angularVelocities_.clear();
  insertEntitiesIntoRegistry(s.entities);
  restoreBehaviorsFromMaps(registry_, s.states, s.timers, s.started);
  registry_.syncPoolOrder();
  roster_ = s.roster;
  entityOwners_.clear();
  for (const auto &[eid, owner] : s.entityOwners) {
    entityOwners_.emplace(eid, owner);
  }
  nextPlayerId_ = s.nextPlayerId == 0 ? 1 : s.nextPlayerId;
  matchEpoch_ = s.matchEpoch == 0 ? 1 : s.matchEpoch;
  pendingPlayerEvents_ = s.pendingPlayerEvents;
  entityViewDirty_ = true;
  createSpatialWorld(/*installAuthoredJoints=*/false);
  physics_->restoreTyped(s.physics);
  tick_ = s.tick;
  generation_ = s.generation;
  rng_ = s.rngState;
  events_.clear();
  events_.reserve(s.events.size());
  for (const auto &ev : s.events) {
    events_.push_back(makeRuntimeEvent(ev));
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
  music_ = s.music;
  presentation_.clear();
  hostRequests_.clear();
  logs_.clear();
  faulted_ = false;
}

void Session::restoreTyped(const SessionSnapshot &saved) {
  requireRecoverable();
  Session candidate(typedDocument_, saved.seed);
  candidate.documentDigest_ = documentDigest_;
  candidate.manifestDigest_ = manifestDigest_;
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
  std::vector<RuntimeEntity> parsedEntities;
  parsedEntities.reserve(rawEntities.size());
  for (const auto &item : rawEntities) {
    parsedEntities.push_back(boundary::runtimeEntityFromJson(item, is2D_));
  }
  std::map<std::string, schema::OpaqueJson> parsedStates;
  for (const auto &[k, v] : s.at("states").items()) {
    parsedStates.emplace(k, schema::fromJson_OpaqueJson(v));
  }
  std::map<std::string, std::vector<TimerEntry>> parsedTimers;
  for (const auto &[k, arr] : s.at("timers").items()) {
    std::vector<TimerEntry> list;
    list.reserve(arr.size());
    for (const auto &t : arr) {
      list.push_back(boundary::timerEntryFromJson(t));
    }
    parsedTimers.emplace(k, std::move(list));
  }
  std::map<std::string, bool> parsedStarted;
  for (const auto &[k, v] : s.at("started").items()) {
    parsedStarted.emplace(k, v.get<bool>());
  }
  registry_ = SceneRegistry(is2D_ ? SceneDimension::Dim2D : SceneDimension::Dim3D);
  angularVelocities_.clear();
  insertEntitiesIntoRegistry(parsedEntities);
  restoreBehaviorsFromMaps(registry_, parsedStates, parsedTimers, parsedStarted);
  registry_.syncPoolOrder();
  roster_.clear();
  entityOwners_.clear();
  nextPlayerId_ = 1;
  matchEpoch_ = 1;
  pendingPlayerEvents_.clear();
  if (s.contains("multiplayer") && s.at("multiplayer").is_object()) {
    const auto &mp = s.at("multiplayer");
    if (mp.contains("roster") && mp.at("roster").is_array()) {
      for (const auto &item : mp.at("roster")) {
        auto entry = boundary::playerRosterEntryFromJson(item);
        const PlayerId pid = entry.playerId;
        roster_.emplace(pid, std::move(entry));
      }
    }
    if (mp.contains("entityOwners") && mp.at("entityOwners").is_object()) {
      for (const auto &[eid, ownerVal] : mp.at("entityOwners").items()) {
        entityOwners_.emplace(eid, ownerVal.get<PlayerId>());
      }
    }
    nextPlayerId_ = mp.value("nextPlayerId", std::uint32_t{1});
    if (nextPlayerId_ == 0) {
      nextPlayerId_ = 1;
    }
    matchEpoch_ = mp.value("matchEpoch", std::uint32_t{1});
    if (matchEpoch_ == 0) {
      matchEpoch_ = 1;
    }
    if (mp.contains("pendingPlayerEvents") && mp.at("pendingPlayerEvents").is_array()) {
      for (const auto &pev : mp.at("pendingPlayerEvents")) {
        pendingPlayerEvents_.push_back(boundary::playerLifecycleEventFromJson(pev));
      }
    }
  }
  entityViewDirty_ = true;
  createSpatialWorld(/*installAuthoredJoints=*/false);
  physics_->restoreTyped(boundary::physicsSnapshotFromJson(s.at("physics")));
  tick_ = s.at("tick").get<std::uint64_t>();
  generation_ = s.at("generation").get<std::uint64_t>();
  rng_ = s.at("rngState").get<std::uint32_t>();
  events_.clear();
  for (const auto &ev : s.at("events")) {
    events_.push_back(makeRuntimeEvent(schema::fromJson_NativeGameEvent(ev)));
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
    cameraYawPitch_ =
        std::pair<double, double>{cs.at("yaw").get<double>(), cs.at("pitch").get<double>()};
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
    if (!fields.is_object()) {
      throw Error("snapshot_error", "Snapshot UI override must be an object");
    }
    UiWidgetOverride ov;
    for (const auto &[fk, fv] : fields.items()) {
      if (fk == "text") {
        ov.text = fv.get<std::string>();
      } else if (fk == "value") {
        ov.value = fv.get<double>();
      } else if (fk == "max") {
        ov.max = fv.get<double>();
      } else if (fk == "visible") {
        ov.visible = fv.get<bool>();
      } else {
        throw Error("snapshot_error", "Unknown snapshot UI override field");
      }
    }
    if (!ov.empty()) {
      uiOverrides_.emplace(wid, std::move(ov));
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
  if (s.dump().size() > std::size_t{16} * 1024 * 1024) {
    throw Error("snapshot_error", "Snapshot exceeds limit");
  }
  finiteTree(s);
  auto envelope = s;
  const auto tag = envelope.at("authentication");
  envelope.erase("authentication");
  if (tag != authenticate(snapshotKey_, envelope)) {
    throw Error("snapshot_error", "Snapshot authentication failed or belongs to another session");
  }
  if (s.at("build") != Build || s.at("document") != schema::toJson(typedDocument_)) {
    throw Error("snapshot_error", "Snapshot build or document mismatch");
  }
  Session candidate(typedDocument_);
  candidate.documentDigest_ = documentDigest_;
  candidate.manifestDigest_ = manifestDigest_;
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
  typedDocument_.swap(other.typedDocument_);
  std::swap(is2D_, other.is2D_);
  std::swap(firstPersonCamera_, other.firstPersonCamera_);
  std::swap(registry_, other.registry_);
  entityView_.swap(other.entityView_);
  std::swap(entityViewDirty_, other.entityViewDirty_);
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
  std::swap(anyScriptHasLateUpdate_, other.anyScriptHasLateUpdate_);
  authoredOrderSeed_.swap(other.authoredOrderSeed_);
  authoredOrderSceneId_.swap(other.authoredOrderSceneId_);
  usedIds_.swap(other.usedIds_);
  std::swap(seed_, other.seed_);
  std::swap(tick_, other.tick_);
  std::swap(generation_, other.generation_);
  std::swap(rng_, other.rng_);
  std::swap(score_, other.score_);
  std::swap(faulted_, other.faulted_);
  roster_.swap(other.roster_);
  entityOwners_.swap(other.entityOwners_);
  angularVelocities_.swap(other.angularVelocities_);
  std::swap(nextPlayerId_, other.nextPlayerId_);
  std::swap(matchEpoch_, other.matchEpoch_);
  pendingPlayerEvents_.swap(other.pendingPlayerEvents_);
}
} // namespace nodetool::game
