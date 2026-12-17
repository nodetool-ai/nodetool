#include "Document.h"
#include "NativeGameJsonCodec.h"
#include "core/VisualHierarchy3D.h"
#include "physics/World2D.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <map>
#include <string_view>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>

namespace nodetool::game {
namespace {

using Index = std::unordered_map<std::string, std::size_t>;
constexpr std::int64_t kMaxSafeInteger = 9007199254740991LL;
constexpr std::size_t kMaxDocumentBytes = std::size_t{4} * 1024 * 1024;
constexpr std::size_t kMaxExpansionBytes = std::size_t{16} * 1024 * 1024;
constexpr std::size_t kMax3dEntities = 100000;
constexpr std::size_t kMax2dEntities = 20000;
constexpr double kTwoPi = 6.283185307179586;

std::size_t utf16Length(std::string_view text) noexcept {
    std::size_t length = 0;
    for (const char c : text) {
        const auto byte = static_cast<unsigned char>(c);
        if ((byte & 0xc0) != 0x80) {
            length += byte >= 0xf0 ? 2 : 1;
        }
    }
    return length;
}

bool isValidEndpointUrl(std::string_view url) noexcept {
    const std::size_t len = utf16Length(url);
    if (len < 1 || len > 2048) { return false; }
    std::size_t prefixLen = 0;
    if (url.starts_with("wss://")) { prefixLen = 6; }
    else if (url.starts_with("ws://")) { prefixLen = 5; }
    else if (url.starts_with("https://")) { prefixLen = 8; }
    else if (url.starts_with("http://")) { prefixLen = 7; }
    else { return false; }
    if (url.size() <= prefixLen) { return false; }
    for (const char c : url) {
        const auto ch = static_cast<unsigned char>(c);
        if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' || ch == '\f' || ch == '\v') {
            return false;
        }
    }
    return true;
}

bool isValidGameId(std::string_view id) noexcept {
    if (id.empty() || id.size() > 128) { return false; }
    auto isAsciiAlnum = [](unsigned char ch) noexcept {
        return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
    };
    if (!isAsciiAlnum(static_cast<unsigned char>(id.front()))) { return false; }
    for (std::size_t i = 1; i < id.size(); ++i) {
        const auto ch = static_cast<unsigned char>(id[i]);
        if (!isAsciiAlnum(ch) && ch != ':' && ch != '_' && ch != '-') { return false; }
    }
    return true;
}

bool isValidUiId(std::string_view id) noexcept {
    const std::size_t len = utf16Length(id);
    return len >= 1 && len <= 64;
}

bool isHexDigit(unsigned char ch) noexcept {
    return (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

bool isValidHexColor(std::string_view color) noexcept {
    if (color.size() != 7 || color[0] != '#') { return false; }
    for (std::size_t i = 1; i < 7; ++i) {
        if (!isHexDigit(static_cast<unsigned char>(color[i]))) { return false; }
    }
    return true;
}

bool isValidSha256Digest(std::string_view digest) noexcept {
    if (digest.size() != 64) { return false; }
    for (const char ch : digest) {
        const auto u = static_cast<unsigned char>(ch);
        if (!((u >= '0' && u <= '9') || (u >= 'a' && u <= 'f'))) { return false; }
    }
    return true;
}

bool isValidAnimatorClipRef(std::string_view ref) noexcept {
    if (!ref.starts_with("clip:")) { return false; }
    const std::string_view suffix = ref.substr(5);
    if (suffix.empty() || suffix.size() > 4) { return false; }
    if (suffix == "0") { return true; }
    if (suffix[0] < '1' || suffix[0] > '9') { return false; }
    for (std::size_t i = 1; i < suffix.size(); ++i) {
        if (suffix[i] < '0' || suffix[i] > '9') { return false; }
    }
    return true;
}

void checkFinite(double value, const std::string& path) {
    if (!std::isfinite(value)) {
        throw Error("validation_error", "Number must be finite", path);
    }
}

void checkRange(double value, double lo, double hi, const std::string& path) {
    if (!std::isfinite(value)) {
        throw Error("validation_error", "Number must be finite", path);
    }
    if (value < lo || value > hi) {
        throw Error("validation_error", "Number out of range", path);
    }
}

void checkPositive(double value, const std::string& path) {
    if (!std::isfinite(value) || value <= 0.0) {
        throw Error("validation_error", "Number must be positive", path);
    }
}

void checkPositiveMax(double value, double hi, const std::string& path) {
    if (!std::isfinite(value) || value <= 0.0 || value > hi) {
        throw Error("validation_error", "Number out of range", path);
    }
}

void checkIntRange(std::int64_t value, std::int64_t lo, std::int64_t hi, const std::string& path) {
    if (value < lo || value > hi) {
        throw Error("validation_error", "Integer out of range", path);
    }
}

void checkFiniteVec3(const std::array<double, 3>& vec, const std::string& path) {
    for (const double value : vec) {
        checkFinite(value, path);
    }
}

void checkBoundedVec3(const std::array<double, 3>& vec, const std::string& path) {
    for (const double value : vec) {
        if (!std::isfinite(value) || std::abs(value) > 1000000.0) {
            throw Error("validation_error", "Physics coordinate exceeds supported range", path);
        }
    }
}

void acyclic(const std::unordered_map<std::string, std::vector<std::string>>& edges, const std::string& label) {
    std::unordered_map<std::string, int> color;
    // Iterative traversal avoids exhausting the host stack on authored hierarchies.
    for (const auto& [start, unused] : edges) {
        (void)unused;
        if (color[start] == 2) { continue; }
        std::vector<std::pair<std::string, bool>> pending{{start, false}};
        while (!pending.empty()) {
            checkCancellation();
            auto [id, leaving] = pending.back();
            pending.pop_back();
            if (leaving) { color[id] = 2; continue; }
            if (color[id] == 1) { throw Error("validation_error", label + " cycle at " + id); }
            if (color[id] == 2) { continue; }
            color[id] = 1;
            pending.emplace_back(id, true);
            const auto found = edges.find(id);
            if (found != edges.end()) {
                for (const auto& next : found->second) { pending.emplace_back(next, false); }
            }
        }
    }
}

schema::NativeGameDocument decodeValidatedDocument(const Json& normalized) {
    auto typed = schema::fromJson_NativeGameDocument(normalized);
    if (std::holds_alternative<schema::OpaqueJson>(typed)) {
        throw Error("validation_error", "Unsupported document dimension");
    }
    return typed;
}

std::string_view runtimeEntityId(const RuntimeEntity& entity) {
    return std::visit([](const auto& item) -> std::string_view { return item.authored.id; }, entity);
}

bool physical3d(const schema::NativeGameEntity& entity) noexcept {
    return entity.body.has_value() || entity.collider.has_value() || entity.character.has_value();
}

bool identityTransform3d(const schema::NativeGameTransform& transform) noexcept {
    return transform.position[0] == 0.0 && transform.position[1] == 0.0 && transform.position[2] == 0.0 &&
           transform.scale[0] == 1.0 && transform.scale[1] == 1.0 && transform.scale[2] == 1.0 &&
           transform.rotation[0] == 0.0 && transform.rotation[1] == 0.0 && transform.rotation[2] == 0.0 &&
           std::abs(transform.rotation[3]) == 1.0;
}

bool isCameraRelative3d(const schema::NativeGameEntity& entity) noexcept {
    if (!entity.visual.has_value()) {
        return false;
    }
    const auto* model = std::get_if<schema::NativeGameVisualModel>(&*entity.visual);
    return model != nullptr && model->cameraRelative.value_or(false);
}

bool visualHasMaterialOrShadow3d(const std::optional<schema::NativeGameVisual>& visual) noexcept {
    if (!visual.has_value()) {
        return false;
    }
    if (const auto* prim = std::get_if<schema::NativeGameVisualPrimitive>(&*visual)) {
        return prim->material.has_value() || prim->castShadow.has_value() || prim->receiveShadow.has_value();
    }
    if (const auto* model = std::get_if<schema::NativeGameVisualModel>(&*visual)) {
        return model->castShadow.has_value() || model->receiveShadow.has_value();
    }
    return false;
}

bool isTransformed2d(const schema::NativeGame2dTransform& transform) noexcept {
    return transform.rotation != 0.0 || transform.scaleX != 1.0 || transform.scaleY != 1.0;
}

bool isMoving2d(const schema::NativeGame2dEntity& entity) noexcept {
    if (!entity.body2d.has_value()) {
        return false;
    }
    return entity.body2d->type == schema::NativeGame2dEntityBody2dType::Kinematic ||
           entity.body2d->velocity.x != 0.0 || entity.body2d->velocity.y != 0.0;
}

template <typename EntityT, typename OverrideT>
EntityT applyOverrideTyped(EntityT entity, const OverrideT& ov) {
    if (ov.name.has_value()) {
        entity.name = *ov.name;
        entity.omittedFields_.reset(EntityT::kOmitted_name);
    }
    if (ov.transform.has_value()) {
        entity.transform = *ov.transform;
        entity.omittedFields_.reset(EntityT::kOmitted_transform);
    }
    if (ov.props.has_value()) {
        for (const auto& [key, value] : *ov.props) {
            entity.props[key] = value;
        }
        entity.omittedFields_.reset(EntityT::kOmitted_props);
    }
    if (ov.behaviors.has_value()) {
        entity.behaviors = *ov.behaviors;
        entity.omittedFields_.reset(EntityT::kOmitted_behaviors);
    }
    if (ov.assetIds.has_value()) {
        entity.assetIds = *ov.assetIds;
        entity.omittedFields_.reset(EntityT::kOmitted_assetIds);
    }
    return entity;
}

std::size_t estimateBehaviorsBytes(const std::vector<schema::NativeGameBehavior>& behaviors) noexcept {
    std::size_t total = 0;
    for (const auto& behavior : behaviors) {
        total += 64 + behavior.id.size() + behavior.scriptId.size();
        for (const auto& [key, value] : behavior.props) {
            total += key.size() + value.raw.size() + 8;
        }
    }
    return total;
}

template <typename OverrideT>
std::size_t estimateOverridesBytes(const std::vector<OverrideT>& overrides) noexcept {
    std::size_t total = 0;
    for (const auto& ov : overrides) {
        total += 32 + ov.entityId.size();
        if (ov.name.has_value()) { total += ov.name->size(); }
        if (ov.transform.has_value()) { total += 64; }
        if (ov.props.has_value()) {
            for (const auto& [key, value] : *ov.props) {
                total += key.size() + value.raw.size() + 8;
            }
        }
        if (const auto& behaviors = ov.behaviors; behaviors.has_value()) {
            total += estimateBehaviorsBytes(*behaviors);
        }
        if (const auto& assetIds = ov.assetIds; assetIds.has_value()) {
            for (const auto& assetId : *assetIds) { total += assetId.size() + 4; }
        }
    }
    return total;
}

std::size_t estimateEntityBytes(const schema::NativeGameEntity& entity) noexcept {
    std::size_t total = 128 + entity.id.size() + entity.name.size();
    if (entity.parentId.has_value()) { total += entity.parentId->size() + 12; }
    if (entity.prefabId.has_value()) { total += entity.prefabId->size() + 12; }
    total += estimateOverridesBytes(entity.prefabOverrides);
    for (const auto& [key, value] : entity.props) { total += key.size() + value.raw.size() + 8; }
    for (const auto& assetId : entity.assetIds) { total += assetId.size() + 4; }
    total += estimateBehaviorsBytes(entity.behaviors);
    if (entity.body.has_value()) {
        total += 64;
        if (entity.body->materialId.has_value()) { total += entity.body->materialId->size() + 8; }
    }
    if (entity.collider.has_value()) {
        if (const auto* mesh = std::get_if<schema::NativeGameColliderOption1>(&*entity.collider)) {
            total += 64 + mesh->vertices.size() * 24 + mesh->indices.size() * 8;
        } else if (const auto* compound = std::get_if<schema::NativeGameColliderOption2>(&*entity.collider)) {
            total += 64 + compound->shapes.size() * 80;
        } else {
            total += 64;
        }
    }
    if (entity.character.has_value()) {
        total += entity.character->motor.has_value() ? 80 : 48;
    }
    if (entity.playerSpawn.has_value()) {
        total += 24 + (entity.playerSpawn->team.has_value() ? entity.playerSpawn->team->size() : 0);
    }
    if (entity.replication.has_value()) {
        total += 48;
        if (entity.replication->properties.has_value()) {
            for (const auto& prop : *entity.replication->properties) {
                total += 32 + prop.key.size();
            }
        }
    }
    if (entity.gameplay.has_value()) { total += 48; }
    if (entity.visual.has_value()) { total += 64; }
    if (entity.camera3d.has_value()) { total += 64; }
    if (entity.animator3d.has_value()) {
        total += 64 + entity.animator3d->initialClip.size();
        for (const auto& [key, value] : entity.animator3d->clips) {
            total += key.size() + value.size() + 8;
        }
    }
    if (entity.light3d.has_value()) { total += 64; }
    if (entity.decal3d.has_value()) {
        total += 64 + entity.decal3d->assetId.size() + entity.decal3d->receiverId.size();
    }
    if (entity.particles.has_value()) {
        total += 32 + entity.particles->emitters.size() * 256;
    }
    return total;
}

std::size_t estimateEntityBytes(const schema::NativeGame2dEntity& entity) noexcept {
    std::size_t total = 128 + entity.id.size() + entity.name.size();
    if (entity.parentId.has_value()) { total += entity.parentId->size() + 12; }
    if (entity.prefabId.has_value()) { total += entity.prefabId->size() + 12; }
    total += estimateOverridesBytes(entity.prefabOverrides);
    for (const auto& [key, value] : entity.props) { total += key.size() + value.raw.size() + 8; }
    for (const auto& assetId : entity.assetIds) { total += assetId.size() + 4; }
    total += estimateBehaviorsBytes(entity.behaviors);
    if (entity.body2d.has_value()) { total += 48; }
    if (entity.collider2d.has_value()) { total += 48; }
    if (entity.sprite.has_value()) { total += 64 + entity.sprite->assetId.size(); }
    if (entity.animator.has_value()) {
        total += 64 + entity.animator->frames.size() * 32;
        if (entity.animator->clips.has_value()) {
            for (const auto& [key, clip] : *entity.animator->clips) {
                total += 32 + key.size() + clip.frames.size() * 32;
            }
        }
    }
    if (entity.tilemap.has_value()) {
        total += 64 + entity.tilemap->assetId.size() + entity.tilemap->tiles.size() * 64;
    }
    if (entity.camera2d.has_value()) { total += 48; }
    if (entity.light2d.has_value()) { total += 64; }
    if (entity.gameplay.has_value()) { total += 48; }
    if (entity.playerSpawn.has_value()) {
        total += 24 + (entity.playerSpawn->team.has_value() ? entity.playerSpawn->team->size() : 0);
    }
    if (entity.replication.has_value()) {
        total += 48;
        if (entity.replication->properties.has_value()) {
            for (const auto& prop : *entity.replication->properties) {
                total += 32 + prop.key.size();
            }
        }
    }
    return total;
}

std::size_t estimateHudBytes(const std::vector<schema::NativeGameHudWidget>& hud) noexcept {
    std::size_t total = 0;
    for (const auto& widget : hud) {
        if (const auto* text = std::get_if<schema::NativeGameHudWidgetText>(&widget)) {
            total += 64 + text->id.size() + text->text.size();
        } else if (const auto* button = std::get_if<schema::NativeGameHudWidgetButton>(&widget)) {
            total += 80 + button->id.size() + button->text.size() + button->action.size();
        } else if (const auto* opaque = std::get_if<schema::OpaqueJson>(&widget)) {
            total += opaque->raw.size();
        }
    }
    return total;
}

std::size_t estimateCommonDocBytes(
    const std::string& id,
    const std::string& title,
    const std::string& initialSceneId,
    const std::vector<schema::NativeGameScript>& scripts,
    const std::vector<schema::NativeGameInputAction>& inputActions,
    const std::vector<schema::NativeGameHudWidget>& hud) noexcept {
    std::size_t total = 192 + id.size() + title.size() + initialSceneId.size();
    for (const auto& script : scripts) {
        total += 40 + script.id.size() + script.source.size();
    }
    for (const auto& action : inputActions) {
        total += 32 + action.id.size();
        for (const auto& binding : action.bindings) { total += binding.size() + 4; }
    }
    total += estimateHudBytes(hud);
    return total;
}

std::size_t estimateDocumentBytes(const schema::NativeGame3dDocument& doc) noexcept {
    std::size_t total = estimateCommonDocBytes(doc.id, doc.title, doc.initialSceneId, doc.scripts, doc.inputActions, doc.hud);
    for (const auto& asset : doc.assets) {
        total += 128 + asset.id.size() + asset.digest.size() + asset.path.size();
        for (const auto& dep : asset.dependencies) { total += dep.size() + 4; }
    }
    for (const auto& scene : doc.scenes) {
        total += 64 + scene.id.size() + scene.name.size();
        if (scene.environment.has_value()) { total += 256; }
        if (scene.joints.has_value()) {
            for (const auto& joint : *scene.joints) {
                total += 128 + joint.id.size() + joint.entityA.size() +
                         (joint.entityB.has_value() ? joint.entityB->size() : 0);
            }
        }
        for (const auto& entity : scene.entities) { total += estimateEntityBytes(entity); }
    }
    if (doc.multiplayer.has_value()) {
        total += 64 + (doc.multiplayer->endpoint.has_value() ? doc.multiplayer->endpoint->size() : 0);
    }
    if (doc.physicsMaterials.has_value()) {
        for (const auto& mat : *doc.physicsMaterials) {
            total += 48 + mat.id.size();
        }
    }
    if (doc.touchControls.has_value()) {
        total += 48;
        if (doc.touchControls->buttons.has_value()) {
            for (const auto& btn : *doc.touchControls->buttons) {
                total += 48 + btn.action.size() + btn.label.size();
            }
        }
    }
    for (const auto& prefab : doc.prefabs) {
        total += 48 + prefab.id.size() + prefab.name.size();
        for (const auto& entity : prefab.entities) { total += estimateEntityBytes(entity); }
    }
    if (doc.camera.has_value()) { total += 128; }
    if (doc.presentation.has_value()) { total += 64; }
    if (doc.ui.has_value()) {
        total += 32;
        for (const auto& node : doc.ui->nodes) {
            if (const auto* panel = std::get_if<schema::NativeGameUiTreeNodesItemPanel>(&node)) {
                total += 96 + panel->id.size();
            } else if (const auto* text = std::get_if<schema::NativeGameUiTreeNodesItemText>(&node)) {
                total += 96 + text->id.size() + text->text.size();
            } else if (const auto* bar = std::get_if<schema::NativeGameUiTreeNodesItemBar>(&node)) {
                total += 96 + bar->id.size();
            } else if (const auto* opaque = std::get_if<schema::OpaqueJson>(&node)) {
                total += opaque->raw.size();
            }
        }
    }
    return total;
}

std::size_t estimateDocumentBytes(const schema::NativeGame2dDocument& doc) noexcept {
    std::size_t total = estimateCommonDocBytes(doc.id, doc.title, doc.initialSceneId, doc.scripts, doc.inputActions, doc.hud);
    for (const auto& asset : doc.assets) {
        total += 128 + asset.id.size() + asset.digest.size() + asset.path.size();
        for (const auto& dep : asset.dependencies) { total += dep.size() + 4; }
    }
    for (const auto& bg : doc.backgrounds) {
        total += 96 + bg.id.size() + bg.assetId.size();
    }
    if (doc.lighting.has_value()) {
        total += 64 + doc.lighting->points.size() * 64;
    }
    for (const auto& scene : doc.scenes) {
        total += 64 + scene.id.size() + scene.name.size();
        if (scene.lighting.has_value()) { total += 64 + scene.lighting->points.size() * 64; }
        if (scene.backgrounds.has_value()) {
            for (const auto& bg : *scene.backgrounds) {
                total += 96 + bg.id.size() + bg.assetId.size();
            }
        }
        for (const auto& entity : scene.entities) { total += estimateEntityBytes(entity); }
    }
    for (const auto& prefab : doc.prefabs) {
        total += 48 + prefab.id.size() + prefab.name.size();
        for (const auto& entity : prefab.entities) { total += estimateEntityBytes(entity); }
    }
    if (doc.multiplayer.has_value()) {
        total += 64 + (doc.multiplayer->endpoint.has_value() ? doc.multiplayer->endpoint->size() : 0);
    }
    if (doc.touchControls.has_value()) {
        total += 48;
        if (doc.touchControls->buttons.has_value()) {
            for (const auto& btn : *doc.touchControls->buttons) {
                total += 48 + btn.action.size() + btn.label.size();
            }
        }
    }
    return total;
}

template <typename DocT, typename RuntimeEntityT>
std::vector<RuntimeEntityT> resolvePrefabsTypedConcrete(
    const DocT& doc,
    const std::string& sceneId,
    std::size_t entityBudget) {
    using SceneT = typename decltype(doc.scenes)::value_type;
    using PrefabT = typename decltype(doc.prefabs)::value_type;
    using EntityT = typename decltype(SceneT::entities)::value_type;

    const SceneT* selectedScene = nullptr;
    for (const auto& scene : doc.scenes) {
        if (scene.id == sceneId) {
            selectedScene = &scene;
            break;
        }
    }
    if (!selectedScene) {
        throw Error("validation_error", "Scene does not exist: " + sceneId);
    }

    std::unordered_map<std::string_view, const PrefabT*> prefabIndex;
    prefabIndex.reserve(doc.prefabs.size());
    std::unordered_map<std::string, std::vector<std::string>> dependencies;
    dependencies.reserve(doc.prefabs.size());
    for (const auto& prefab : doc.prefabs) {
        prefabIndex.emplace(prefab.id, &prefab);
        auto& edges = dependencies[prefab.id];
        for (const auto& entity : prefab.entities) {
            if (entity.prefabId.has_value()) {
                edges.push_back(*entity.prefabId);
            }
        }
    }
    acyclic(dependencies, "Prefab dependency");

    struct PendingEntity {
        EntityT entity;
        std::size_t bytes = 0;
    };

    std::vector<RuntimeEntityT> result;
    result.reserve(selectedScene->entities.size());
    std::vector<PendingEntity> pending;
    pending.reserve(selectedScene->entities.size());
    std::unordered_set<std::string> ids;
    ids.reserve(selectedScene->entities.size());
    std::size_t bytes = 0;
    std::size_t pendingBytes = 0;

    auto enqueue = [&](EntityT child) {
        const std::size_t size = estimateEntityBytes(child);
        if (size > kMaxExpansionBytes - pendingBytes) {
            throw Error("resource_limit", "Prefab expansion work exceeds 16 MiB budget");
        }
        pendingBytes += size;
        pending.push_back(PendingEntity{std::move(child), size});
    };

    for (auto it = selectedScene->entities.rbegin(); it != selectedScene->entities.rend(); ++it) {
        enqueue(*it);
    }

    while (!pending.empty()) {
        checkCancellation();
        auto item = std::move(pending.back());
        pending.pop_back();
        pendingBytes -= item.bytes;
        auto& entity = item.entity;

        if (result.size() >= entityBudget) {
            throw Error("resource_limit", "Expanded scene exceeds entity budget");
        }
        const std::string id = entity.id;
        if (!ids.insert(id).second) {
            throw Error("validation_error", "Expanded prefab identity collision: " + id);
        }

        if (entity.prefabId.has_value()) {
            const std::string prefabId = *entity.prefabId;
            const auto foundPrefab = prefabIndex.find(prefabId);
            if (foundPrefab == prefabIndex.end()) {
                throw Error("validation_error", "Prefab does not exist: " + prefabId);
            }
            const auto& prefab = *foundPrefab->second;
            std::unordered_map<std::string_view, std::size_t> overrides;
            overrides.reserve(entity.prefabOverrides.size());
            for (std::size_t i = 0; i < entity.prefabOverrides.size(); ++i) {
                overrides.emplace(entity.prefabOverrides[i].entityId, i);
            }
            if (prefab.entities.size() > entityBudget - result.size() - pending.size() - 1) {
                throw Error("resource_limit", "Expanded scene exceeds entity budget");
            }
            for (auto it = prefab.entities.rbegin(); it != prefab.entities.rend(); ++it) {
                const auto found = overrides.find(it->id);
                EntityT child = found == overrides.end()
                    ? *it
                    : applyOverrideTyped(*it, entity.prefabOverrides[found->second]);
                child.id = id + ":" + child.id;
                child.omittedFields_.reset(EntityT::kOmitted_id);
                child.parentId = child.parentId.has_value()
                    ? (id + ":" + *child.parentId)
                    : id;
                enqueue(std::move(child));
            }
            entity.prefabId.reset();
            entity.prefabOverrides.clear();
            entity.omittedFields_.reset(EntityT::kOmitted_prefabOverrides);
        }

        const std::size_t entityBytes = estimateEntityBytes(entity);
        if (entityBytes > kMaxExpansionBytes - bytes) {
            throw Error("resource_limit", "Expanded scene exceeds 16 MiB budget");
        }
        bytes += entityBytes;
        RuntimeEntityT runtime;
        runtime.authored = std::move(entity);
        result.emplace_back(std::move(runtime));
    }

    return result;
}

template <typename DocT, typename RuntimeEntityT>
std::vector<RuntimeEntity> resolvePrefabsTypedImpl(
    const DocT& doc,
    const std::string& sceneId,
    std::size_t entityBudget) {
    auto concrete = resolvePrefabsTypedConcrete<DocT, RuntimeEntityT>(doc, sceneId, entityBudget);
    std::vector<RuntimeEntity> result;
    result.reserve(concrete.size());
    for (auto& item : concrete) {
        result.emplace_back(std::move(item));
    }
    return result;
}

// --- Pure C++ Typed Document Validation ---

void checkAssetPath(const std::string& assetPath) {
    if (assetPath.empty() || assetPath.front() == '/' ||
        assetPath.find('\\') != std::string::npos ||
        assetPath.find(':') != std::string::npos) {
        throw Error("validation_error", "Asset path must be workspace-relative", "/assets");
    }
    for (const auto& part : std::filesystem::path(assetPath)) {
        if (part == ".." || part == ".") {
            throw Error("validation_error", "Asset path contains traversal", "/assets");
        }
    }
}

void validateSpriteFrame(const schema::NativeGame2dEntitySpriteFrame& frame, const std::string& path) {
    if (frame.x < 0 || frame.y < 0 || frame.width <= 0 || frame.height <= 0) {
        throw Error("validation_error", "Invalid sprite frame", path);
    }
}

void validateGameplay(const schema::NativeGameGameplay& gameplay, const std::string& path) {
    checkRange(gameplay.health, 0.0, 1000000.0, path + "/health");
    checkRange(gameplay.scoreValue, -1000000.0, 1000000.0, path + "/scoreValue");
    if (gameplay.lifetimeTicks.has_value()) {
        checkIntRange(*gameplay.lifetimeTicks, 1, 1000000, path + "/lifetimeTicks");
    }
}

void validateQuaternionNormalized(const std::array<double, 4>& quat, const std::string& path) {
    double norm = 0.0;
    for (const double value : quat) {
        checkFinite(value, path);
        norm += value * value;
    }
    if (std::abs(norm - 1.0) > 0.0001) {
        throw Error("validation_error", "Rotation quaternion must be normalized", path);
    }
}

void validateMultiplayerConfig(const schema::NativeGameMultiplayerConfig& mp) {
    checkIntRange(mp.maxPlayers, 1, 16, "/multiplayer/maxPlayers");
    if (mp.tickRate.has_value() && *mp.tickRate != 60) {
        throw Error("validation_error", "Multiplayer tickRate must be 60", "/multiplayer/tickRate");
    }
    checkIntRange(mp.snapshotRate, 1, 60, "/multiplayer/snapshotRate");
    checkRange(mp.reconnectGraceSeconds, 0.0, 300.0, "/multiplayer/reconnectGraceSeconds");
    if (mp.endpoint.has_value() && !isValidEndpointUrl(*mp.endpoint)) {
        throw Error("validation_error", "Invalid multiplayer endpoint URL", "/multiplayer/endpoint");
    }
}

void validateTouchControls(const schema::NativeGameTouchControls& tc) {
    if (tc.deadzone.has_value()) {
        checkRange(*tc.deadzone, 0.0, 0.95, "/touchControls/deadzone");
    }
    if (tc.lookSensitivity.has_value()) {
        checkPositiveMax(*tc.lookSensitivity, 100.0, "/touchControls/lookSensitivity");
    }
    if (tc.buttons.has_value()) {
        if (tc.buttons->size() > 16) {
            throw Error("validation_error", "Too many touch control buttons", "/touchControls/buttons");
        }
        for (std::size_t i = 0; i < tc.buttons->size(); ++i) {
            const auto& btn = (*tc.buttons)[i];
            const auto bPath = "/touchControls/buttons/" + std::to_string(i);
            if (!isValidGameId(btn.action)) {
                throw Error("validation_error", "Invalid touch button action", bPath + "/action");
            }
            const std::size_t labelLen = utf16Length(btn.label);
            if (labelLen < 1 || labelLen > 64) {
                throw Error("validation_error", "Invalid touch button label", bPath + "/label");
            }
            if (btn.position.has_value()) {
                checkRange(btn.position->x, 0.0, 1.0, bPath + "/position/x");
                checkRange(btn.position->y, 0.0, 1.0, bPath + "/position/y");
            }
        }
    }
}

Index validatePhysicsMaterials3d(const std::optional<std::vector<schema::NativeGamePhysicsMaterial>>& materials) {
    Index ids;
    if (!materials.has_value()) {
        return ids;
    }
    if (materials->size() > 256) {
        throw Error("validation_error", "Too many physics materials", "/physicsMaterials");
    }
    ids.reserve(materials->size());
    for (std::size_t i = 0; i < materials->size(); ++i) {
        const auto& mat = (*materials)[i];
        const auto mPath = "/physicsMaterials/" + std::to_string(i);
        if (!isValidGameId(mat.id)) {
            throw Error("validation_error", "Invalid physics material id", mPath + "/id");
        }
        if (!ids.emplace(mat.id, i).second) {
            throw Error("validation_error", "Duplicate id: " + mat.id, mPath + "/id");
        }
        checkRange(mat.friction, 0.0, 100.0, mPath + "/friction");
        checkRange(mat.restitution, 0.0, 1.0, mPath + "/restitution");
        if (mat.linearDamping.has_value()) {
            checkRange(*mat.linearDamping, 0.0, 1.0, mPath + "/linearDamping");
        }
        if (mat.angularDamping.has_value()) {
            checkRange(*mat.angularDamping, 0.0, 1.0, mPath + "/angularDamping");
        }
    }
    return ids;
}

void validatePlayerSpawn(const schema::NativeGamePlayerSpawn& spawn, const std::string& path) {
    checkIntRange(spawn.slot, 0, 255, path + "/slot");
    if (spawn.team.has_value()) {
        const std::size_t len = utf16Length(*spawn.team);
        if (len < 1 || len > 64) {
            throw Error("validation_error", "Invalid playerSpawn team", path + "/team");
        }
    }
}

void validateReplication(const schema::NativeGameReplication& rep, const std::string& path) {
    if (rep.priority.has_value()) {
        checkRange(*rep.priority, 0.0, 1000.0, path + "/priority");
    }
    if (rep.properties.has_value()) {
        if (rep.properties->size() > 64) {
            throw Error("validation_error", "Too many replicated properties", path + "/properties");
        }
        std::unordered_set<std::string_view> keys;
        keys.reserve(rep.properties->size());
        for (std::size_t i = 0; i < rep.properties->size(); ++i) {
            const auto& prop = (*rep.properties)[i];
            const auto pPath = path + "/properties/" + std::to_string(i);
            const std::size_t keyLen = utf16Length(prop.key);
            if (keyLen < 1 || keyLen > 64) {
                throw Error("validation_error", "Invalid replicated property key", pPath + "/key");
            }
            if (!keys.insert(prop.key).second) {
                throw Error("validation_error", "Duplicate replicated property key: " + prop.key, pPath + "/key");
            }
            if (prop.maxBytes.has_value()) {
                checkIntRange(*prop.maxBytes, 1, 4096, pPath + "/maxBytes");
            }
        }
    }
}

bool hasVolumeCollider3d(const std::optional<schema::NativeGameCollider>& collider) noexcept {
    return collider.has_value() &&
           (std::holds_alternative<schema::NativeGameColliderOption0>(*collider) ||
            std::holds_alternative<schema::NativeGameColliderOption2>(*collider));
}

void validateBody3dFields(
    const schema::NativeGameBody& body,
    const std::optional<schema::NativeGameCollider>& collider,
    const Index& physicsMaterials,
    const std::string& bodyPath) {
    checkPositiveMax(body.mass, 1000000.0, bodyPath + "/mass");
    checkFiniteVec3(body.velocity, bodyPath + "/velocity");
    if (body.materialId.has_value()) {
        if (!isValidGameId(*body.materialId) || !physicsMaterials.contains(*body.materialId)) {
            throw Error("validation_error", "Physics material does not exist: " + *body.materialId, bodyPath + "/materialId");
        }
    }
    if (body.friction.has_value()) {
        checkRange(*body.friction, 0.0, 100.0, bodyPath + "/friction");
    }
    if (body.restitution.has_value()) {
        checkRange(*body.restitution, 0.0, 1.0, bodyPath + "/restitution");
    }
    if (body.linearDamping.has_value()) {
        checkRange(*body.linearDamping, 0.0, 1.0, bodyPath + "/linearDamping");
    }
    if (body.angularDamping.has_value()) {
        checkRange(*body.angularDamping, 0.0, 1.0, bodyPath + "/angularDamping");
    }
    if (body.density.has_value()) {
        checkPositiveMax(*body.density, 1000000.0, bodyPath + "/density");
        if (body.omittedFields_.test(schema::NativeGameBody::kOmitted_mass) && !hasVolumeCollider3d(collider)) {
            throw Error("validation_error", "Body density without explicit mass requires a volume collider", bodyPath + "/density");
        }
    }
    if (body.angularVelocity.has_value()) {
        checkBoundedVec3(*body.angularVelocity, bodyPath + "/angularVelocity");
    }
}

void validateCompoundCollider3d(const schema::NativeGameColliderOption2& col, const std::string& colPath) {
    if (col.shape != "compound") {
        throw Error("validation_error", "Invalid compound collider shape", colPath + "/shape");
    }
    if (col.shapes.empty() || col.shapes.size() > 64) {
        throw Error("validation_error", "Invalid compound collider sub-shape count", colPath + "/shapes");
    }
    for (std::size_t i = 0; i < col.shapes.size(); ++i) {
        const auto& sub = col.shapes[i];
        const auto sPath = colPath + "/shapes/" + std::to_string(i);
        checkBoundedVec3(sub.position, sPath + "/position");
        validateQuaternionNormalized(sub.rotation, sPath + "/rotation");
        for (const double ext : sub.halfExtents) {
            checkPositiveMax(ext, 10000.0, sPath + "/halfExtents");
        }
        checkPositiveMax(sub.radius, 10000.0, sPath + "/radius");
        checkPositiveMax(sub.halfHeight, 10000.0, sPath + "/halfHeight");
    }
    checkIntRange(col.layer, 0, 15, colPath + "/layer");
    checkIntRange(col.mask, 0, 65535, colPath + "/mask");
}

void validateCharacterMotor3d(const schema::NativeGameCharacterMotor& motor, const std::string& path) {
    if (motor.acceleration.has_value()) {
        checkRange(*motor.acceleration, 0.0, 1000.0, path + "/acceleration");
    }
    if (motor.braking.has_value()) {
        checkRange(*motor.braking, 0.0, 1000.0, path + "/braking");
    }
    if (motor.airControl.has_value()) {
        checkRange(*motor.airControl, 0.0, 1.0, path + "/airControl");
    }
    if (motor.maxSlopeDegrees.has_value()) {
        checkRange(*motor.maxSlopeDegrees, 0.0, 89.0, path + "/maxSlopeDegrees");
    }
}

void validateSceneJoints3d(
    const std::vector<schema::NativeGameJoint3D>& joints,
    const std::vector<RuntimeEntity3D>& expanded,
    const std::unordered_map<std::string_view, std::size_t>& ids,
    const std::string& path) {
    if (joints.size() > 1024) {
        throw Error("validation_error", "Too many scene joints", path);
    }
    std::unordered_set<std::string_view> jointIds;
    jointIds.reserve(joints.size());
    for (std::size_t i = 0; i < joints.size(); ++i) {
        const auto& joint = joints[i];
        const auto jPath = path + "/" + std::to_string(i);
        if (!isValidGameId(joint.id)) {
            throw Error("validation_error", "Invalid joint id", jPath + "/id");
        }
        if (!jointIds.insert(joint.id).second) {
            throw Error("validation_error", "Duplicate id: " + joint.id, jPath + "/id");
        }
        if (joint.kind != "hinge") {
            throw Error("validation_error", "Invalid joint kind", jPath + "/kind");
        }
        if (!isValidGameId(joint.entityA)) {
            throw Error("validation_error", "Invalid joint entityA id", jPath + "/entityA");
        }
        const auto foundA = ids.find(joint.entityA);
        if (foundA == ids.end()) {
            throw Error("validation_error", "Joint entityA does not exist: " + joint.entityA, jPath + "/entityA");
        }
        const auto& entA = expanded[foundA->second].authored;
        if (entA.character.has_value() || (!entA.body.has_value() && !entA.collider.has_value())) {
            throw Error("validation_error", "Joint entityA must reference a non-character physics body", jPath + "/entityA");
        }
        if (joint.entityB.has_value()) {
            if (!isValidGameId(*joint.entityB)) {
                throw Error("validation_error", "Invalid joint entityB id", jPath + "/entityB");
            }
            if (*joint.entityB == joint.entityA) {
                throw Error("validation_error", "Joint cannot connect an entity to itself", jPath + "/entityB");
            }
            const auto foundB = ids.find(*joint.entityB);
            if (foundB == ids.end()) {
                throw Error("validation_error", "Joint entityB does not exist: " + *joint.entityB, jPath + "/entityB");
            }
            const auto& entB = expanded[foundB->second].authored;
            if (entB.character.has_value() || (!entB.body.has_value() && !entB.collider.has_value())) {
                throw Error("validation_error", "Joint entityB must reference a non-character physics body", jPath + "/entityB");
            }
        }
        checkBoundedVec3(joint.anchorA, jPath + "/anchorA");
        checkBoundedVec3(joint.anchorB, jPath + "/anchorB");
        checkFiniteVec3(joint.axisA, jPath + "/axisA");
        const double lenSqA = joint.axisA[0] * joint.axisA[0] + joint.axisA[1] * joint.axisA[1] + joint.axisA[2] * joint.axisA[2];
        if (lenSqA <= 1e-12) {
            throw Error("validation_error", "Hinge axisA must have non-zero length", jPath + "/axisA");
        }
        checkFiniteVec3(joint.axisB, jPath + "/axisB");
        const double lenSqB = joint.axisB[0] * joint.axisB[0] + joint.axisB[1] * joint.axisB[1] + joint.axisB[2] * joint.axisB[2];
        if (lenSqB <= 1e-12) {
            throw Error("validation_error", "Hinge axisB must have non-zero length", jPath + "/axisB");
        }
        if (joint.minAngle.has_value()) {
            checkRange(*joint.minAngle, -kTwoPi, kTwoPi, jPath + "/minAngle");
        }
        if (joint.maxAngle.has_value()) {
            checkRange(*joint.maxAngle, -kTwoPi, kTwoPi, jPath + "/maxAngle");
        }
        if (joint.minAngle.has_value() && joint.maxAngle.has_value() && *joint.minAngle > *joint.maxAngle) {
            throw Error("validation_error", "Hinge minAngle cannot exceed maxAngle", jPath);
        }
        if (joint.motorTargetVelocity.has_value()) {
            checkRange(*joint.motorTargetVelocity, -1000.0, 1000.0, jPath + "/motorTargetVelocity");
        }
        if (joint.maxMotorTorque.has_value()) {
            checkRange(*joint.maxMotorTorque, 0.0, 1000000.0, jPath + "/maxMotorTorque");
        }
    }
}

template <typename RuntimeEntityT>
void validateScenePlayerSpawns(
    const std::optional<schema::NativeGameMultiplayerConfig>& multiplayer,
    const std::vector<RuntimeEntityT>& expanded) {
    if (!multiplayer.has_value() || !multiplayer->enabled) {
        return;
    }
    std::unordered_set<std::int64_t> seenSlots;
    for (const auto& item : expanded) {
        const auto& entity = item.authored;
        if (!entity.playerSpawn.has_value()) { continue; }
        const std::int64_t slot = entity.playerSpawn->slot;
        if (slot < 0 || slot >= multiplayer->maxPlayers) {
            throw Error("validation_error", "Player spawn slot out of range for multiplayer maxPlayers", "/scenes/expanded/playerSpawn/slot");
        }
        if (!seenSlots.insert(slot).second) {
            throw Error("validation_error", "Duplicate playerSpawn slot in scene: " + std::to_string(slot), "/scenes/expanded/playerSpawn/slot");
        }
    }
}

struct DensityOmittedMassLocation {
    bool isPrefab = false;
    std::size_t containerIdx = 0;
    std::size_t entityIdx = 0;
};

bool rawEntityHasDensityWithoutMass(const Json& rawEntity) noexcept {
    if (!rawEntity.is_object()) { return false; }
    const auto bodyIt = rawEntity.find("body");
    return bodyIt != rawEntity.end() && bodyIt->is_object() &&
           bodyIt->contains("density") && !bodyIt->contains("mass");
}

std::vector<DensityOmittedMassLocation> collectDensityOmittedMassLocations(const Json& rawDoc) {
    std::vector<DensityOmittedMassLocation> locations;
    if (!rawDoc.is_object()) { return locations; }
    auto scan = [&](const char* key, bool isPrefab) {
        const auto containerIt = rawDoc.find(key);
        if (containerIt == rawDoc.end() || !containerIt->is_array()) { return; }
        for (std::size_t i = 0; i < containerIt->size(); ++i) {
            const auto& item = (*containerIt)[i];
            if (!item.is_object()) { continue; }
            const auto entIt = item.find("entities");
            if (entIt == item.end() || !entIt->is_array()) { continue; }
            for (std::size_t j = 0; j < entIt->size(); ++j) {
                if (rawEntityHasDensityWithoutMass((*entIt)[j])) {
                    locations.push_back(DensityOmittedMassLocation{isPrefab, i, j});
                }
            }
        }
    };
    scan("scenes", false);
    scan("prefabs", true);
    return locations;
}

void applyDensityOmittedMassLocations(
    schema::NativeGame3dDocument& doc3d,
    const std::vector<DensityOmittedMassLocation>& locations) noexcept {
    for (const auto& loc : locations) {
        if (loc.isPrefab) {
            if (loc.containerIdx < doc3d.prefabs.size() &&
                loc.entityIdx < doc3d.prefabs[loc.containerIdx].entities.size()) {
                auto& body = doc3d.prefabs[loc.containerIdx].entities[loc.entityIdx].body;
                if (body.has_value()) {
                    body->omittedFields_.set(schema::NativeGameBody::kOmitted_mass);
                }
            }
        } else if (loc.containerIdx < doc3d.scenes.size() &&
                   loc.entityIdx < doc3d.scenes[loc.containerIdx].entities.size()) {
            auto& body = doc3d.scenes[loc.containerIdx].entities[loc.entityIdx].body;
            if (body.has_value()) {
                body->omittedFields_.set(schema::NativeGameBody::kOmitted_mass);
            }
        }
    }
}

void preserveDensityOmittedMassInTransaction3d(
    const Json& rawTx,
    schema::NativeGameTransaction& typedTx) noexcept {
    if (!rawTx.is_object()) { return; }
    const auto opsIt = rawTx.find("operations");
    if (opsIt == rawTx.end() || !opsIt->is_array() || opsIt->size() != typedTx.operations.size()) {
        return;
    }
    for (std::size_t i = 0; i < typedTx.operations.size(); ++i) {
        const auto& rawOp = (*opsIt)[i];
        if (!rawOp.is_object()) { continue; }
        std::visit([&](auto& op) {
            using T = std::decay_t<decltype(op)>;
            if constexpr (std::is_same_v<T, schema::NativeGameOperationAddEntity> ||
                          std::is_same_v<T, schema::NativeGameOperationUpdateEntity>) {
                const auto entIt = rawOp.find("entity");
                if (entIt != rawOp.end() && rawEntityHasDensityWithoutMass(*entIt) && op.entity.body.has_value()) {
                    op.entity.body->omittedFields_.set(schema::NativeGameBody::kOmitted_mass);
                }
            } else if constexpr (std::is_same_v<T, schema::NativeGameOperationAddScene>) {
                const auto scIt = rawOp.find("scene");
                if (scIt != rawOp.end() && scIt->is_object()) {
                    const auto entIt = scIt->find("entities");
                    if (entIt != scIt->end() && entIt->is_array() && entIt->size() == op.scene.entities.size()) {
                        for (std::size_t j = 0; j < op.scene.entities.size(); ++j) {
                            if (rawEntityHasDensityWithoutMass((*entIt)[j]) && op.scene.entities[j].body.has_value()) {
                                op.scene.entities[j].body->omittedFields_.set(schema::NativeGameBody::kOmitted_mass);
                            }
                        }
                    }
                }
            } else if constexpr (std::is_same_v<T, schema::NativeGameOperationAddPrefab>) {
                const auto pfIt = rawOp.find("prefab");
                if (pfIt != rawOp.end() && pfIt->is_object()) {
                    const auto entIt = pfIt->find("entities");
                    if (entIt != pfIt->end() && entIt->is_array() && entIt->size() == op.prefab.entities.size()) {
                        for (std::size_t j = 0; j < op.prefab.entities.size(); ++j) {
                            if (rawEntityHasDensityWithoutMass((*entIt)[j]) && op.prefab.entities[j].body.has_value()) {
                                op.prefab.entities[j].body->omittedFields_.set(schema::NativeGameBody::kOmitted_mass);
                            }
                        }
                    }
                }
            } else if constexpr (std::is_same_v<T, schema::NativeGameOperationReplaceDocument>) {
                const auto docIt = rawOp.find("document");
                if (docIt != rawOp.end()) {
                    applyDensityOmittedMassLocations(op.document, collectDensityOmittedMassLocations(*docIt));
                }
            }
        }, typedTx.operations[i]);
    }
}

void validatePropsKeys(const std::map<std::string, schema::OpaqueJson>& props, const std::string& path) {
    for (const auto& [key, unused] : props) {
        (void)unused;
        if (utf16Length(key) > 128) {
            throw Error("validation_error", "Prop key exceeds 128 characters", path);
        }
    }
}

void validateBehaviors(
    const std::vector<schema::NativeGameBehavior>& behaviors,
    const Index& scripts,
    const std::string& path) {
    if (behaviors.size() > 128) {
        throw Error("validation_error", "Too many behaviors", path);
    }
    std::unordered_set<std::string_view> behaviorIds;
    behaviorIds.reserve(behaviors.size());
    for (std::size_t i = 0; i < behaviors.size(); ++i) {
        const auto& behavior = behaviors[i];
        const auto bPath = path + "/" + std::to_string(i);
        if (!isValidGameId(behavior.id)) {
            throw Error("validation_error", "Invalid behavior id: " + behavior.id, bPath + "/id");
        }
        if (!behaviorIds.insert(behavior.id).second) {
            throw Error("validation_error", "Duplicate id: " + behavior.id, bPath + "/id");
        }
        if (!isValidGameId(behavior.scriptId) || !scripts.contains(behavior.scriptId)) {
            throw Error("validation_error", "Behavior script does not exist", path);
        }
        validatePropsKeys(behavior.props, bPath + "/props");
        checkIntRange(behavior.maxCommands, 1, 1024, bPath + "/maxCommands");
        checkPositiveMax(behavior.maxTickMs, 20.0, bPath + "/maxTickMs");
        checkIntRange(behavior.maxStateBytes, 1, 1048576, bPath + "/maxStateBytes");
        checkIntRange(behavior.maxTimers, 0, 128, bPath + "/maxTimers");
    }
}

void validateInputActions(const std::vector<schema::NativeGameInputAction>& inputActions) {
    if (inputActions.size() > 256) {
        throw Error("validation_error", "Too many input actions", "/inputActions");
    }
    Index ids;
    ids.reserve(inputActions.size());
    for (std::size_t i = 0; i < inputActions.size(); ++i) {
        const auto& action = inputActions[i];
        const auto aPath = "/inputActions/" + std::to_string(i);
        if (!isValidGameId(action.id)) {
            throw Error("validation_error", "Invalid input action id", aPath + "/id");
        }
        if (!ids.emplace(action.id, i).second) {
            throw Error("validation_error", "Duplicate id: " + action.id, aPath + "/id");
        }
        if (action.bindings.size() > 32) {
            throw Error("validation_error", "Too many input bindings", aPath + "/bindings");
        }
        for (const auto& binding : action.bindings) {
            const std::size_t len = utf16Length(binding);
            if (len < 1 || len > 128) {
                throw Error("validation_error", "Invalid input binding", aPath + "/bindings");
            }
        }
    }
}

Index validateScripts(const std::vector<schema::NativeGameScript>& scripts) {
    if (scripts.size() > 10000) {
        throw Error("validation_error", "Too many scripts", "/scripts");
    }
    Index ids;
    ids.reserve(scripts.size());
    for (std::size_t i = 0; i < scripts.size(); ++i) {
        checkCancellation();
        const auto& script = scripts[i];
        const auto sPath = "/scripts/" + std::to_string(i);
        if (!isValidGameId(script.id)) {
            throw Error("validation_error", "Invalid script id", sPath + "/id");
        }
        if (!ids.emplace(script.id, i).second) {
            throw Error("validation_error", "Duplicate id: " + script.id, sPath + "/id");
        }
        if (utf16Length(script.source) > 1048576) {
            throw Error("validation_error", "Script source exceeds limit", sPath + "/source");
        }
        if (script.language != schema::NativeGameScriptLanguage::Js &&
            script.language != schema::NativeGameScriptLanguage::Luau) {
          throw Error("validation_error", "Unsupported script language", sPath + "/language");
        }
        checkIntRange(script.stateVersion, 1, 1000000, sPath + "/stateVersion");
    }
    return ids;
}

template <typename AssetT>
void validateCommonAssetFields(const AssetT& asset, const std::string& path) {
    if (!isValidGameId(asset.id)) {
        throw Error("validation_error", "Invalid asset id", path + "/id");
    }
    if (!isValidSha256Digest(asset.digest)) {
        throw Error("validation_error", "Invalid asset digest", path + "/digest");
    }
    const std::size_t pathLen = utf16Length(asset.path);
    if (pathLen < 1 || pathLen > 4096) {
        throw Error("validation_error", "Asset path must be workspace-relative", "/assets");
    }
    checkAssetPath(asset.path);
    checkIntRange(asset.size, 0, 2147483647LL, path + "/size");
    if (asset.dependencies.size() > 1024) {
        throw Error("validation_error", "Too many asset dependencies", path + "/dependencies");
    }
    for (const auto& dep : asset.dependencies) {
        if (!isValidGameId(dep)) {
            throw Error("validation_error", "Invalid asset dependency id", path + "/dependencies");
        }
    }
    if (asset.importSettings.has_value()) {
        checkIntRange(asset.importSettings->maxVertices, 1, 1000000, path + "/importSettings/maxVertices");
        checkIntRange(asset.importSettings->maxIndices, 1, 3000000, path + "/importSettings/maxIndices");
        checkIntRange(asset.importSettings->maxNodes, 1, 10000, path + "/importSettings/maxNodes");
    }
}

Index validateAssets3d(const std::vector<schema::NativeGameAsset>& assets) {
    if (assets.size() > 100000) {
        throw Error("validation_error", "Too many assets", "/assets");
    }
    Index ids;
    ids.reserve(assets.size());
    for (std::size_t i = 0; i < assets.size(); ++i) {
        checkCancellation();
        const auto& asset = assets[i];
        const auto aPath = "/assets/" + std::to_string(i);
        if (!ids.emplace(asset.id, i).second) {
            throw Error("validation_error", "Duplicate id: " + asset.id, aPath + "/id");
        }
        validateCommonAssetFields(asset, aPath);
    }
    return ids;
}

Index validateAssets2d(const std::vector<schema::NativeGame2dAsset>& assets) {
    if (assets.size() > 100000) {
        throw Error("validation_error", "Too many assets", "/assets");
    }
    Index ids;
    ids.reserve(assets.size());
    for (std::size_t i = 0; i < assets.size(); ++i) {
        checkCancellation();
        const auto& asset = assets[i];
        const auto aPath = "/assets/" + std::to_string(i);
        if (!ids.emplace(asset.id, i).second) {
            throw Error("validation_error", "Duplicate id: " + asset.id, aPath + "/id");
        }
        validateCommonAssetFields(asset, aPath);
        if (asset.pivot.has_value()) {
            checkRange(asset.pivot->x, 0.0, 1.0, aPath + "/pivot/x");
            checkRange(asset.pivot->y, 0.0, 1.0, aPath + "/pivot/y");
        }
        if (asset.trim.has_value()) {
            if (asset.trim->sourceWidth <= 0 || asset.trim->sourceHeight <= 0 ||
                asset.trim->x < 0 || asset.trim->y < 0) {
                throw Error("validation_error", "Invalid asset trim", aPath + "/trim");
            }
        }
    }
    return ids;
}

void validateHudWidgets(const std::vector<schema::NativeGameHudWidget>& hud) {
    if (hud.size() > 256) {
        throw Error("validation_error", "Too many HUD widgets", "/hud");
    }
    for (std::size_t i = 0; i < hud.size(); ++i) {
        const auto hPath = "/hud/" + std::to_string(i);
        std::visit([&](const auto& widget) {
            using T = std::decay_t<decltype(widget)>;
            if constexpr (std::is_same_v<T, schema::NativeGameHudWidgetText>) {
                if (widget.kind != "text") { throw Error("validation_error", "Invalid HUD widget kind", hPath); }
                if (!isValidGameId(widget.id)) { throw Error("validation_error", "Invalid HUD widget id", hPath + "/id"); }
                for (const double b : widget.bounds) { checkRange(b, 0.0, 1.0, hPath + "/bounds"); }
                if (utf16Length(widget.text) > 4096) { throw Error("validation_error", "HUD text too long", hPath + "/text"); }
            } else if constexpr (std::is_same_v<T, schema::NativeGameHudWidgetButton>) {
                if (widget.kind != "button") { throw Error("validation_error", "Invalid HUD widget kind", hPath); }
                if (!isValidGameId(widget.id)) { throw Error("validation_error", "Invalid HUD widget id", hPath + "/id"); }
                for (const double b : widget.bounds) { checkRange(b, 0.0, 1.0, hPath + "/bounds"); }
                if (utf16Length(widget.text) > 256) { throw Error("validation_error", "HUD button text too long", hPath + "/text"); }
                if (!isValidGameId(widget.action)) { throw Error("validation_error", "Invalid HUD button action", hPath + "/action"); }
            } else {
                throw Error("validation_error", "Invalid HUD widget", hPath);
            }
        }, hud[i]);
    }
}

void validateEnvironment3d(const schema::NativeGameEnvironment3D& env, const std::string& path) {
    if (!isValidHexColor(env.background)) {
        throw Error("validation_error", "Invalid environment background color", path + "/background");
    }
    if (!isValidHexColor(env.ambient.color)) {
        throw Error("validation_error", "Invalid ambient color", path + "/ambient/color");
    }
    checkRange(env.ambient.intensity, 0.0, 4.0, path + "/ambient/intensity");
    if (env.fog.has_value()) {
        if (env.fog->kind != "height") {
            throw Error("validation_error", "Invalid fog kind", path + "/fog/kind");
        }
        if (!isValidHexColor(env.fog->color)) {
            throw Error("validation_error", "Invalid fog color", path + "/fog/color");
        }
        checkRange(env.fog->density, 0.000001, 10.0, path + "/fog/density");
        checkRange(env.fog->baseHeight, -10000.0, 10000.0, path + "/fog/baseHeight");
        checkRange(env.fog->heightFalloff, 0.000001, 100.0, path + "/fog/heightFalloff");
        checkRange(env.fog->maxOpacity, 0.0, 1.0, path + "/fog/maxOpacity");
    }
    const auto* mapSize = std::get_if<std::int64_t>(&env.shadows.mapSize);
    if (!mapSize || (*mapSize != 512 && *mapSize != 1024 && *mapSize != 2048)) {
        throw Error("validation_error", "Invalid shadow map size", path + "/shadows/mapSize");
    }
    checkPositiveMax(env.shadows.extent, 1000000.0, path + "/shadows/extent");
    if (env.shadows.cascades.has_value()) {
        checkIntRange(env.shadows.cascades->count, 2, 4, path + "/shadows/cascades/count");
        checkRange(env.shadows.cascades->split, 0.0, 1.0, path + "/shadows/cascades/split");
        checkPositiveMax(env.shadows.cascades->maxDistance, 5000.0, path + "/shadows/cascades/maxDistance");
    }
    if (env.sky.has_value()) {
        std::visit([&](const auto& sky) {
            using T = std::decay_t<decltype(sky)>;
            if constexpr (std::is_same_v<T, schema::NativeGameEnvironment3DSkyColor>) {
                if (sky.kind != "color") {
                    throw Error("validation_error", "Invalid sky kind", path + "/sky/kind");
                }
            } else if constexpr (std::is_same_v<T, schema::NativeGameEnvironment3DSkyProcedural>) {
                if (sky.kind != "procedural") {
                    throw Error("validation_error", "Invalid sky kind", path + "/sky/kind");
                }
                if (sky.sunEntityId.has_value() && utf16Length(*sky.sunEntityId) < 1) {
                    throw Error("validation_error", "Invalid sky sunEntityId", path + "/sky/sunEntityId");
                }
                checkRange(sky.turbidity, 1.0, 20.0, path + "/sky/turbidity");
                checkRange(sky.rayleigh, 0.0, 4.0, path + "/sky/rayleigh");
                if (!isValidHexColor(sky.groundColor)) {
                    throw Error("validation_error", "Invalid sky groundColor", path + "/sky/groundColor");
                }
                checkRange(sky.intensity, 0.0, 8.0, path + "/sky/intensity");
            } else {
                throw Error("validation_error", "Invalid sky definition", path + "/sky");
            }
        }, *env.sky);
    }
    if (!env.postProcessing.enabled) {
        throw Error("validation_error", "Post-processing must be enabled", path + "/postProcessing/enabled");
    }
    checkRange(env.postProcessing.exposure, 0.03125, 16.0, path + "/postProcessing/exposure");
    if (env.postProcessing.toneMapping != "agx") {
        throw Error("validation_error", "Unsupported toneMapping", path + "/postProcessing/toneMapping");
    }
    if (env.postProcessing.antialias != "smaa") {
        throw Error("validation_error", "Unsupported antialias", path + "/postProcessing/antialias");
    }
    if (env.postProcessing.bloom.has_value()) {
        checkRange(env.postProcessing.bloom->threshold, 0.0, 8.0, path + "/postProcessing/bloom/threshold");
        checkRange(env.postProcessing.bloom->softness, 0.0, 0.5, path + "/postProcessing/bloom/softness");
        checkRange(env.postProcessing.bloom->radius, 0.0, 1.0, path + "/postProcessing/bloom/radius");
        checkRange(env.postProcessing.bloom->intensity, 0.0, 4.0, path + "/postProcessing/bloom/intensity");
    }
    if (env.postProcessing.vignette.has_value()) {
        checkRange(env.postProcessing.vignette->intensity, 0.0, 1.0, path + "/postProcessing/vignette/intensity");
        checkRange(env.postProcessing.vignette->radius, 0.0, 1.0, path + "/postProcessing/vignette/radius");
        checkRange(env.postProcessing.vignette->softness, 0.01, 1.0, path + "/postProcessing/vignette/softness");
    }
}

void validateCamera3d(const schema::NativeGameCamera& camera) {
    std::visit([](const auto& cam) {
        using T = std::decay_t<decltype(cam)>;
        if constexpr (std::is_same_v<T, schema::NativeGameFixedCamera>) {
            checkFiniteVec3(cam.position, "/camera/position");
            checkFiniteVec3(cam.target, "/camera/target");
            checkRange(cam.fov, 1.0, 179.0, "/camera/fov");
            if (cam.up.has_value()) { checkFiniteVec3(*cam.up, "/camera/up"); }
            if (cam.near.has_value()) { checkPositiveMax(*cam.near, 1000000.0, "/camera/near"); }
            if (cam.far.has_value()) { checkPositiveMax(*cam.far, 1000000000.0, "/camera/far"); }
            if (cam.near.value_or(0.05) >= cam.far.value_or(10000.0)) {
                throw Error("validation_error", "Camera far plane must exceed near plane", "/camera");
            }
        } else if constexpr (std::is_same_v<T, schema::NativeGameFirstPersonCamera>) {
            if (cam.kind != "firstPerson") {
                throw Error("validation_error", "Invalid camera kind", "/camera/kind");
            }
            if (!isValidGameId(cam.targetId)) {
                throw Error("validation_error", "Invalid first-person camera targetId", "/camera/targetId");
            }
            checkFiniteVec3(cam.offset, "/camera/offset");
            checkRange(cam.yaw, -1000000.0, 1000000.0, "/camera/yaw");
            checkRange(cam.pitch, -1.55, 1.55, "/camera/pitch");
            checkRange(cam.sensitivity, 0.0, 1.0, "/camera/sensitivity");
            checkRange(cam.minPitch, -1.55, 1.55, "/camera/minPitch");
            checkRange(cam.maxPitch, -1.55, 1.55, "/camera/maxPitch");
            checkRange(cam.fov, 1.0, 179.0, "/camera/fov");
            checkPositiveMax(cam.near, 1000000.0, "/camera/near");
            checkPositiveMax(cam.far, 1000000000.0, "/camera/far");
            if (cam.near >= cam.far) {
                throw Error("validation_error", "Camera far plane must exceed near plane", "/camera");
            }
            if (cam.minPitch > cam.pitch || cam.pitch > cam.maxPitch) {
                throw Error("validation_error", "Invalid first-person camera pitch bounds", "/camera");
            }
        } else {
            throw Error("validation_error", "Invalid camera configuration", "/camera");
        }
    }, camera);
}

void validatePresentation(const schema::NativeGamePresentation& presentation) {
    checkPositiveMax(presentation.aspectRatio, 100.0, "/presentation/aspectRatio");
    checkPositiveMax(presentation.hudWidth, 4096.0, "/presentation/hudWidth");
    checkPositiveMax(presentation.hudHeight, 4096.0, "/presentation/hudHeight");
}

template <typename NodeT>
void validateUiPlacement(const NodeT& node, const std::string& path) {
    if (!isValidUiId(node.id)) {
        throw Error("validation_error", "Invalid UI node id", path + "/id");
    }
    if (node.parent.has_value() && !isValidUiId(*node.parent)) {
        throw Error("validation_error", "Invalid UI parent id", path + "/parent");
    }
    if (node.anchor.has_value()) {
        checkRange(node.anchor->x, 0.0, 1.0, path + "/anchor/x");
        checkRange(node.anchor->y, 0.0, 1.0, path + "/anchor/y");
    }
    if (node.pivot.has_value()) {
        checkRange(node.pivot->x, 0.0, 1.0, path + "/pivot/x");
        checkRange(node.pivot->y, 0.0, 1.0, path + "/pivot/y");
    }
    if (node.offset.has_value()) {
        checkRange(node.offset->x, -4096.0, 4096.0, path + "/offset/x");
        checkRange(node.offset->y, -4096.0, 4096.0, path + "/offset/y");
    }
    if (node.width.has_value()) { checkPositiveMax(*node.width, 4096.0, path + "/width"); }
    if (node.height.has_value()) { checkPositiveMax(*node.height, 4096.0, path + "/height"); }
    if (node.opacity.has_value()) { checkRange(*node.opacity, 0.0, 1.0, path + "/opacity"); }
}

void validateUiTree(
    const schema::NativeGameUiTree& ui,
    const schema::NativeGame3dDocument& doc,
    const Index& assets) {
    if (!doc.presentation.has_value()) {
        throw Error("validation_error", "Widget UI requires presentation dimensions", "/presentation");
    }
    if (ui.nodes.size() > 256) {
        throw Error("validation_error", "Too many UI nodes", "/ui/nodes");
    }
    std::map<std::string, std::string> preceding;
    for (std::size_t i = 0; i < ui.nodes.size(); ++i) {
        const auto nPath = "/ui/nodes/" + std::to_string(i);
        std::visit([&](const auto& node) {
            using T = std::decay_t<decltype(node)>;
            if constexpr (std::is_same_v<T, schema::OpaqueJson>) {
                throw Error("validation_error", "Invalid UI node", nPath);
            } else {
                validateUiPlacement(node, nPath);
                std::string kind;
                if constexpr (std::is_same_v<T, schema::NativeGameUiTreeNodesItemPanel>) {
                    if (node.kind != "panel") { throw Error("validation_error", "Invalid UI node kind", nPath); }
                    kind = "panel";
                    if (node.color.has_value() && !isValidHexColor(*node.color)) {
                        throw Error("validation_error", "Invalid UI panel color", nPath + "/color");
                    }
                    if (node.cornerRadius.has_value()) {
                        checkRange(*node.cornerRadius, 0.0, 256.0, nPath + "/cornerRadius");
                    }
                } else if constexpr (std::is_same_v<T, schema::NativeGameUiTreeNodesItemText>) {
                    if (node.kind != "text") { throw Error("validation_error", "Invalid UI node kind", nPath); }
                    kind = "text";
                    if (node.size.has_value()) { checkPositiveMax(*node.size, 256.0, nPath + "/size"); }
                    if (node.color.has_value() && !isValidHexColor(*node.color)) {
                        throw Error("validation_error", "Invalid UI text color", nPath + "/color");
                    }
                    if (utf16Length(node.text) > 256) {
                        throw Error("validation_error", "UI text too long", nPath + "/text");
                    }
                    if (node.fontId.has_value()) {
                        if (!isValidUiId(*node.fontId) || !assets.contains(*node.fontId) ||
                            doc.assets[assets.at(*node.fontId)].kind != schema::NativeGameAssetKind::Font) {
                            throw Error("validation_error", "UI font requires a font asset", "/ui/nodes/fontId");
                        }
                    }
                } else if constexpr (std::is_same_v<T, schema::NativeGameUiTreeNodesItemBar>) {
                    if (node.kind != "bar") { throw Error("validation_error", "Invalid UI node kind", nPath); }
                    kind = "bar";
                    if (node.value.has_value()) { checkRange(*node.value, 0.0, 1000000000.0, nPath + "/value"); }
                    if (node.max.has_value()) { checkPositiveMax(*node.max, 1000000000.0, nPath + "/max"); }
                    if (node.color.has_value() && !isValidHexColor(*node.color)) {
                        throw Error("validation_error", "Invalid UI bar color", nPath + "/color");
                    }
                    if (node.background.has_value() && !isValidHexColor(*node.background)) {
                        throw Error("validation_error", "Invalid UI bar background", nPath + "/background");
                    }
                }
                if (preceding.contains(node.id)) {
                    throw Error("validation_error", "Duplicate UI node", "/ui/nodes");
                }
                if (node.parent.has_value()) {
                    const auto found = preceding.find(*node.parent);
                    if (found == preceding.end() || found->second != "panel") {
                        throw Error("validation_error", "UI parent must be a preceding panel", "/ui/nodes/parent");
                    }
                }
                if (kind != "text" && (!node.width.has_value() || !node.height.has_value())) {
                    throw Error("validation_error", "UI panels and bars require dimensions", "/ui/nodes");
                }
                preceding.emplace(node.id, std::move(kind));
            }
        }, ui.nodes[i]);
    }
}

template <typename RangeVariantT>
void validateParticleRange(const RangeVariantT& value, double lo, double hi, const std::string& path) {
    std::visit([&](const auto& item) {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            checkRange(item, lo, hi, path);
        } else if constexpr (std::is_same_v<T, schema::OpaqueJson>) {
            throw Error("validation_error", "Invalid particle range", path);
        } else {
            checkRange(item.min, lo, hi, path + "/min");
            checkRange(item.max, lo, hi, path + "/max");
        }
    }, value);
}

void validateParticleEmitter(const schema::NativeGameParticleEmitter& emitter, const std::string& path) {
    if (!isValidUiId(emitter.id)) {
        throw Error("validation_error", "Invalid particle emitter id", path + "/id");
    }
    checkRange(emitter.duration, 0.01, 600.0, path + "/duration");
    checkRange(emitter.rate, 0.0, 1000.0, path + "/rate");
    if (emitter.bursts.size() > 8) {
        throw Error("validation_error", "Too many particle bursts", path + "/bursts");
    }
    for (std::size_t i = 0; i < emitter.bursts.size(); ++i) {
        const auto& b = emitter.bursts[i];
        const auto bPath = path + "/bursts/" + std::to_string(i);
        checkRange(b.time, 0.0, 600.0, bPath + "/time");
        checkIntRange(b.count, 1, 1024, bPath + "/count");
        checkIntRange(b.cycles, 1, 100, bPath + "/cycles");
        checkRange(b.interval, 0.01, 60.0, bPath + "/interval");
    }
    checkIntRange(emitter.maxParticles, 1, 4096, path + "/maxParticles");
    std::visit([&](const auto& shape) {
        using T = std::decay_t<decltype(shape)>;
        if constexpr (std::is_same_v<T, schema::NativeGameParticleEmitterShapePoint>) {
            if (shape.kind != "point") { throw Error("validation_error", "Invalid emitter shape kind", path + "/shape"); }
        } else if constexpr (std::is_same_v<T, schema::NativeGameParticleEmitterShapeSphere>) {
            if (shape.kind != "sphere") { throw Error("validation_error", "Invalid emitter shape kind", path + "/shape"); }
            checkRange(shape.radius, 0.0, 1000.0, path + "/shape/radius");
        } else if constexpr (std::is_same_v<T, schema::NativeGameParticleEmitterShapeCone>) {
            if (shape.kind != "cone") { throw Error("validation_error", "Invalid emitter shape kind", path + "/shape"); }
            checkRange(shape.angle, 0.0, 90.0, path + "/shape/angle");
            checkRange(shape.radius, 0.0, 1000.0, path + "/shape/radius");
        } else if constexpr (std::is_same_v<T, schema::NativeGameParticleEmitterShapeBox>) {
            if (shape.kind != "box") { throw Error("validation_error", "Invalid emitter shape kind", path + "/shape"); }
            checkRange(shape.size.x, 0.0, 1000.0, path + "/shape/size/x");
            checkRange(shape.size.y, 0.0, 1000.0, path + "/shape/size/y");
            checkRange(shape.size.z, 0.0, 1000.0, path + "/shape/size/z");
        } else {
            throw Error("validation_error", "Invalid particle emitter shape", path + "/shape");
        }
    }, emitter.shape);
    validateParticleRange(emitter.lifetime, 0.01, 60.0, path + "/lifetime");
    validateParticleRange(emitter.speed, 0.0, 1000.0, path + "/speed");
    validateParticleRange(emitter.size, 0.0, 1000.0, path + "/size");
    validateParticleRange(emitter.rotation, -1000000.0, 1000000.0, path + "/rotation");
    validateParticleRange(emitter.angularVelocity, -1000000.0, 1000000.0, path + "/angularVelocity");
    if (!isValidHexColor(emitter.color)) {
        throw Error("validation_error", "Invalid particle color", path + "/color");
    }
    checkRange(emitter.opacity, 0.0, 1.0, path + "/opacity");
    if (emitter.sizeOverLifetime.has_value()) {
        if (emitter.sizeOverLifetime->empty() || emitter.sizeOverLifetime->size() > 16) {
            throw Error("validation_error", "Invalid sizeOverLifetime curve", path + "/sizeOverLifetime");
        }
        for (const auto& pt : *emitter.sizeOverLifetime) {
            checkRange(pt.t, 0.0, 1.0, path + "/sizeOverLifetime");
            checkRange(pt.value, 0.0, 100.0, path + "/sizeOverLifetime");
        }
    }
    if (emitter.opacityOverLifetime.has_value()) {
        if (emitter.opacityOverLifetime->empty() || emitter.opacityOverLifetime->size() > 16) {
            throw Error("validation_error", "Invalid opacityOverLifetime curve", path + "/opacityOverLifetime");
        }
        for (const auto& pt : *emitter.opacityOverLifetime) {
            checkRange(pt.t, 0.0, 1.0, path + "/opacityOverLifetime");
            checkRange(pt.value, 0.0, 1.0, path + "/opacityOverLifetime");
        }
    }
    if (emitter.colorOverLifetime.has_value()) {
        if (emitter.colorOverLifetime->empty() || emitter.colorOverLifetime->size() > 8) {
            throw Error("validation_error", "Invalid colorOverLifetime gradient", path + "/colorOverLifetime");
        }
        for (const auto& pt : *emitter.colorOverLifetime) {
            checkRange(pt.t, 0.0, 1.0, path + "/colorOverLifetime");
            if (!isValidHexColor(pt.color)) {
                throw Error("validation_error", "Invalid gradient color", path + "/colorOverLifetime");
            }
        }
    }
    checkRange(emitter.gravity.x, -1000.0, 1000.0, path + "/gravity/x");
    checkRange(emitter.gravity.y, -1000.0, 1000.0, path + "/gravity/y");
    checkRange(emitter.gravity.z, -1000.0, 1000.0, path + "/gravity/z");
    checkRange(emitter.drag, 0.0, 100.0, path + "/drag");
    if (emitter.render.has_value()) {
        std::visit([&](const auto& render) {
            using T = std::decay_t<decltype(render)>;
            if constexpr (std::is_same_v<T, schema::NativeGameParticleRenderBillboard>) {
                if (render.kind != "billboard") { throw Error("validation_error", "Invalid particle render kind", path + "/render"); }
            } else if constexpr (std::is_same_v<T, schema::NativeGameParticleRenderStretched>) {
                if (render.kind != "stretched") { throw Error("validation_error", "Invalid particle render kind", path + "/render"); }
                checkRange(render.length, 0.0, 100.0, path + "/render/length");
                checkRange(render.speedScale, 0.0, 10.0, path + "/render/speedScale");
            } else if constexpr (std::is_same_v<T, schema::NativeGameParticleRenderMesh>) {
                if (render.kind != "mesh" || render.shape != "tetrahedron" || render.align != "world") {
                    throw Error("validation_error", "Invalid mesh particle render", path + "/render");
                }
            } else {
                throw Error("validation_error", "Invalid particle render", path + "/render");
            }
        }, *emitter.render);
    }
    if (emitter.softness.has_value()) {
        checkRange(*emitter.softness, 0.0, 100.0, path + "/softness");
    }
}

void validateLighting2d(const schema::NativeGame2dSceneLighting& lighting, const std::string& path) {
    if (!isValidHexColor(lighting.ambient.color)) {
        throw Error("validation_error", "Invalid 2D ambient color", path + "/ambient/color");
    }
    checkRange(lighting.ambient.intensity, 0.0, 1.0, path + "/ambient/intensity");
    if (lighting.points.size() > 32) {
        throw Error("validation_error", "Too many 2D point lights", path + "/points");
    }
    for (std::size_t i = 0; i < lighting.points.size(); ++i) {
        const auto& pt = lighting.points[i];
        const auto pPath = path + "/points/" + std::to_string(i);
        checkFinite(pt.x, pPath + "/x");
        checkFinite(pt.y, pPath + "/y");
        if (!isValidHexColor(pt.color)) {
            throw Error("validation_error", "Invalid 2D light color", pPath + "/color");
        }
        checkRange(pt.intensity, 0.0, 4.0, pPath + "/intensity");
        checkPositive(pt.radius, pPath + "/radius");
        checkRange(pt.falloff, 0.5, 4.0, pPath + "/falloff");
    }
}

void validateCamera2d(const schema::NativeGame2dEntityCamera2d& cam, const std::string& path) {
    checkPositive(cam.zoom, path + "/zoom");
    checkPositive(cam.width, path + "/width");
    checkPositive(cam.height, path + "/height");
}

void validateBackgroundLayer2d(
    const schema::NativeGame2dSceneBackgroundsItem& bg,
    const schema::NativeGame2dDocument& doc,
    const Index& assets,
    const std::string& path) {
    if (utf16Length(bg.id) < 1) {
        throw Error("validation_error", "Invalid background id", path + "/id");
    }
    if (utf16Length(bg.assetId) < 1 || !assets.contains(bg.assetId) ||
        doc.assets[assets.at(bg.assetId)].kind != schema::NativeGameAssetKind::Image) {
        throw Error("validation_error", "2D visual requires an image asset", "/assets");
    }
    checkPositive(bg.width, path + "/width");
    checkPositive(bg.height, path + "/height");
    checkFinite(bg.origin.x, path + "/origin/x");
    checkFinite(bg.origin.y, path + "/origin/y");
    checkRange(bg.parallax.x, 0.0, 1.0, path + "/parallax/x");
    checkRange(bg.parallax.y, 0.0, 1.0, path + "/parallax/y");
    checkFinite(bg.scrollRate.x, path + "/scrollRate/x");
    checkFinite(bg.scrollRate.y, path + "/scrollRate/y");
    if (bg.frame.has_value()) {
        validateSpriteFrame(*bg.frame, path + "/frame");
    }
}

template <typename ContainerT, typename AccessorFn>
void validatePhysics3d(
    const ContainerT& items,
    const std::unordered_map<std::string_view, std::size_t>& ids,
    const std::string& path,
    AccessorFn&& getEntity) {
    // Each ancestry link is visited once, including large chains of visual anchors.
    std::vector<std::uint8_t> visited(items.size(), 0);
    std::vector<bool> blocked(items.size(), false);
    for (std::size_t startIdx = 0; startIdx < items.size(); ++startIdx) {
        checkCancellation();
        if (visited[startIdx]) { continue; }
        std::vector<std::size_t> chain;
        std::size_t cursor = startIdx;
        bool ancestorBlocked = false;
        while (!visited[cursor]) {
            const schema::NativeGameEntity& entity = getEntity(items[cursor]);
            chain.push_back(cursor);
            if (!entity.parentId.has_value()) { break; }
            cursor = ids.at(*entity.parentId);
        }
        if (visited[cursor]) {
            ancestorBlocked = blocked[cursor];
        }
        for (auto it = chain.rbegin(); it != chain.rend(); ++it) {
            const std::size_t idx = *it;
            const schema::NativeGameEntity& entity = getEntity(items[idx]);
            if (physical3d(entity)) {
                if (ancestorBlocked) {
                    throw Error("validation_error", "Physics entity has a transformed or physical ancestor", path);
                }
                if (entity.body.has_value() && entity.character.has_value()) {
                    throw Error("validation_error", "Character and body cannot own the same transform", path);
                }
                for (const double scale : entity.transform.scale) {
                    if (scale != 1.0) {
                        throw Error("validation_error", "Physics scale must be identity", path);
                    }
                }
                checkBoundedVec3(entity.transform.position, path);
                if (entity.body.has_value()) {
                    checkBoundedVec3(entity.body->velocity, path);
                    if (entity.body->angularVelocity.has_value()) {
                        checkBoundedVec3(*entity.body->angularVelocity, path);
                    }
                }
                if (entity.collider.has_value()) {
                    if (const auto* mesh = std::get_if<schema::NativeGameColliderOption1>(&*entity.collider)) {
                        if (entity.character.has_value() ||
                            (entity.body.has_value() && entity.body->type != schema::NativeGameBodyType::Static)) {
                            throw Error("validation_error", "Triangle mesh requires a static body", path);
                        }
                        if (mesh->indices.size() % 3 != 0) {
                            throw Error("validation_error", "Mesh indices require triangles", path);
                        }
                        for (const std::int64_t value : mesh->indices) {
                            if (value < 0 || static_cast<std::size_t>(value) >= mesh->vertices.size()) {
                                throw Error("validation_error", "Mesh index out of range", path);
                            }
                        }
                        for (const auto& vertex : mesh->vertices) {
                            checkBoundedVec3(vertex, path);
                        }
                    } else if (const auto* compound = std::get_if<schema::NativeGameColliderOption2>(&*entity.collider)) {
                        for (const auto& sub : compound->shapes) {
                            checkBoundedVec3(sub.position, path);
                        }
                    }
                }
            }
            ancestorBlocked = ancestorBlocked || physical3d(entity) ||
                              !identityTransform3d(entity.transform) || isCameraRelative3d(entity);
            visited[idx] = 1;
            blocked[idx] = ancestorBlocked;
        }
    }
}

template <typename ContainerT, typename AccessorFn>
void validatePhysics2d(
    const ContainerT& items,
    const std::unordered_map<std::string_view, std::size_t>& ids,
    const std::string& path,
    AccessorFn&& getEntity) {
    // Each ancestry link is visited once, including large chains of visual anchors.
    std::vector<std::uint8_t> visited(items.size(), 0);
    std::vector<bool> blocked(items.size(), false);
    std::vector<bool> moving(items.size(), false);
    for (std::size_t startIdx = 0; startIdx < items.size(); ++startIdx) {
        checkCancellation();
        if (visited[startIdx]) { continue; }
        std::vector<std::size_t> chain;
        std::size_t cursor = startIdx;
        bool ancestorBlocked = false;
        bool ancestorMoving = false;
        while (!visited[cursor]) {
            const schema::NativeGame2dEntity& entity = getEntity(items[cursor]);
            chain.push_back(cursor);
            if (!entity.parentId.has_value()) { break; }
            cursor = ids.at(*entity.parentId);
        }
        if (visited[cursor]) {
            ancestorBlocked = blocked[cursor];
            ancestorMoving = moving[cursor];
        }
        for (auto it = chain.rbegin(); it != chain.rend(); ++it) {
            const std::size_t idx = *it;
            const schema::NativeGame2dEntity& entity = getEntity(items[idx]);
            const bool transformed = isTransformed2d(entity.transform);
            const bool spatial = entity.body2d.has_value() || entity.collider2d.has_value() || entity.tilemap.has_value();
            if (spatial && ancestorMoving) {
                throw Error("validation_error", "2D physics ancestors must be fixed", path);
            }
            if (spatial && (ancestorBlocked || transformed)) {
                throw Error("validation_error", "2D physics cannot be rotated or scaled", path);
            }
            if ((entity.collider2d.has_value() || entity.tilemap.has_value() || entity.camera2d.has_value()) &&
                (ancestorBlocked || transformed)) {
                throw Error("validation_error", "2D collider, tilemap or camera cannot be rotated or scaled", path);
            }
            ancestorBlocked = ancestorBlocked || transformed;
            ancestorMoving = ancestorMoving || isMoving2d(entity);
            visited[idx] = 1;
            blocked[idx] = ancestorBlocked;
            moving[idx] = ancestorMoving;
        }
    }
}

void validateEntity3dComponents(
    const schema::NativeGameEntity& entity,
    const Index& physicsMaterials,
    const std::string& entityPath) {
    checkFiniteVec3(entity.transform.position, entityPath + "/transform/position");
    checkFiniteVec3(entity.transform.scale, entityPath + "/transform/scale");
    validateQuaternionNormalized(entity.transform.rotation, entityPath + "/transform/rotation");
    for (const double value : entity.transform.scale) {
        if (value == 0.0) {
            throw Error("validation_error", "Scale must be nonzero", entityPath + "/transform/scale");
        }
    }
    if (entity.body.has_value()) {
        validateBody3dFields(*entity.body, entity.collider, physicsMaterials, entityPath + "/body");
    }
    if (entity.collider.has_value()) {
        std::visit([&](const auto& col) {
            using T = std::decay_t<decltype(col)>;
            if constexpr (std::is_same_v<T, schema::NativeGameColliderOption0>) {
                for (const double ext : col.halfExtents) {
                    checkPositiveMax(ext, 10000.0, entityPath + "/collider/halfExtents");
                }
                checkPositiveMax(col.radius, 10000.0, entityPath + "/collider/radius");
                checkPositiveMax(col.halfHeight, 10000.0, entityPath + "/collider/halfHeight");
                checkIntRange(col.layer, 0, 15, entityPath + "/collider/layer");
                checkIntRange(col.mask, 0, 65535, entityPath + "/collider/mask");
            } else if constexpr (std::is_same_v<T, schema::NativeGameColliderOption1>) {
                if (col.shape != "mesh") {
                    throw Error("validation_error", "Invalid mesh collider shape", entityPath + "/collider/shape");
                }
                if (col.vertices.size() < 3 || col.vertices.size() > 100000) {
                    throw Error("validation_error", "Invalid mesh collider vertex count", entityPath + "/collider/vertices");
                }
                if (col.indices.size() < 3 || col.indices.size() > 300000) {
                    throw Error("validation_error", "Invalid mesh collider index count", entityPath + "/collider/indices");
                }
                for (const auto& v : col.vertices) {
                    checkFiniteVec3(v, entityPath + "/collider/vertices");
                }
                for (const std::int64_t idx : col.indices) {
                    checkIntRange(idx, 0, 99999, entityPath + "/collider/indices");
                }
                checkIntRange(col.layer, 0, 15, entityPath + "/collider/layer");
                checkIntRange(col.mask, 0, 65535, entityPath + "/collider/mask");
            } else if constexpr (std::is_same_v<T, schema::NativeGameColliderOption2>) {
                validateCompoundCollider3d(col, entityPath + "/collider");
            } else {
                throw Error("validation_error", "Invalid collider", entityPath + "/collider");
            }
        }, *entity.collider);
    }
    if (entity.character.has_value()) {
        checkRange(entity.character->speed, 0.0, 1000.0, entityPath + "/character/speed");
        checkRange(entity.character->jumpSpeed, 0.0, 1000.0, entityPath + "/character/jumpSpeed");
        checkRange(entity.character->maxSlopeDegrees, 0.0, 89.0, entityPath + "/character/maxSlopeDegrees");
        checkRange(entity.character->stepHeight, 0.0, 10.0, entityPath + "/character/stepHeight");
        if (entity.character->motor.has_value()) {
            validateCharacterMotor3d(*entity.character->motor, entityPath + "/character/motor");
        }
    }
    if (entity.playerSpawn.has_value()) {
        validatePlayerSpawn(*entity.playerSpawn, entityPath + "/playerSpawn");
    }
    if (entity.replication.has_value()) {
        validateReplication(*entity.replication, entityPath + "/replication");
    }
    if (entity.gameplay.has_value()) {
        validateGameplay(*entity.gameplay, entityPath + "/gameplay");
    }
    if (entity.visual.has_value()) {
        std::visit([&](const auto& vis) {
            using T = std::decay_t<decltype(vis)>;
            if constexpr (std::is_same_v<T, schema::NativeGameVisualPrimitive>) {
                if (vis.kind != "primitive") {
                    throw Error("validation_error", "Invalid visual kind", entityPath + "/visual/kind");
                }
                for (const double c : vis.color) { checkRange(c, 0.0, 1.0, entityPath + "/visual/color"); }
                checkFiniteVec3(vis.size, entityPath + "/visual/size");
                if (vis.material.has_value()) {
                    const auto& mat = *vis.material;
                    const auto mPath = entityPath + "/visual/material";
                    if (!isValidHexColor(mat.color)) { throw Error("validation_error", "Invalid material color", mPath + "/color"); }
                    checkRange(mat.metalness, 0.0, 1.0, mPath + "/metalness");
                    checkRange(mat.roughness, 0.0, 1.0, mPath + "/roughness");
                    checkRange(mat.opacity, 0.0, 1.0, mPath + "/opacity");
                    if (mat.emissive.has_value() && !isValidHexColor(*mat.emissive)) {
                        throw Error("validation_error", "Invalid material emissive color", mPath + "/emissive");
                    }
                    checkRange(mat.alphaCutoff, 0.0, 1.0, mPath + "/alphaCutoff");
                }
            } else if constexpr (std::is_same_v<T, schema::NativeGameVisualModel>) {
                if (vis.kind != "model") {
                    throw Error("validation_error", "Invalid visual kind", entityPath + "/visual/kind");
                }
                if (!isValidGameId(vis.assetId)) {
                    throw Error("validation_error", "Invalid model asset id", entityPath + "/visual/assetId");
                }
            } else {
                throw Error("validation_error", "Invalid visual", entityPath + "/visual");
            }
        }, *entity.visual);
    }
    if (entity.camera3d.has_value()) {
        const auto cPath = entityPath + "/camera3d";
        if (entity.camera3d->projection.kind != "perspective") {
            throw Error("validation_error", "Invalid camera3d projection kind", cPath + "/projection/kind");
        }
        checkPositiveMax(entity.camera3d->projection.fov, 179.0, cPath + "/projection/fov");
        checkPositiveMax(entity.camera3d->projection.near, 1000000.0, cPath + "/projection/near");
        checkPositiveMax(entity.camera3d->projection.far, 1000000000.0, cPath + "/projection/far");
        if (entity.camera3d->behavior.kind != "fixed") {
            throw Error("validation_error", "Invalid camera3d behavior kind", cPath + "/behavior/kind");
        }
    }
    if (entity.animator3d.has_value()) {
        const auto aPath = entityPath + "/animator3d";
        for (const auto& [clipName, clipRef] : entity.animator3d->clips) {
            if (!isValidUiId(clipName) || !isValidAnimatorClipRef(clipRef)) {
                throw Error("validation_error", "Invalid animator3d clip entry", aPath + "/clips");
            }
        }
        if (!isValidUiId(entity.animator3d->initialClip)) {
            throw Error("validation_error", "Invalid animator3d initialClip", aPath + "/initialClip");
        }
        checkRange(entity.animator3d->playbackRate, 0.0, 8.0, aPath + "/playbackRate");
    }
    if (entity.light3d.has_value()) {
        const auto lPath = entityPath + "/light3d";
        std::visit([&](const auto& light) {
            using T = std::decay_t<decltype(light)>;
            if constexpr (std::is_same_v<T, schema::NativeGameLight3DDirectional>) {
                if (light.kind != "directional") { throw Error("validation_error", "Invalid light3d kind", lPath + "/kind"); }
                if (!isValidHexColor(light.color)) { throw Error("validation_error", "Invalid light3d color", lPath + "/color"); }
                checkRange(light.intensity, 0.0, 100.0, lPath + "/intensity");
                if (light.shadowBias.has_value()) { checkRange(*light.shadowBias, -0.01, 0.01, lPath + "/shadowBias"); }
                if (light.shadowNormalBias.has_value()) { checkRange(*light.shadowNormalBias, 0.0, 1.0, lPath + "/shadowNormalBias"); }
            } else if constexpr (std::is_same_v<T, schema::NativeGameLight3DPoint>) {
                if (light.kind != "point") { throw Error("validation_error", "Invalid light3d kind", lPath + "/kind"); }
                if (!isValidHexColor(light.color)) { throw Error("validation_error", "Invalid light3d color", lPath + "/color"); }
                checkRange(light.intensity, 0.0, 100.0, lPath + "/intensity");
                checkPositiveMax(light.range, 1000000.0, lPath + "/range");
                checkRange(light.decay, 0.0, 4.0, lPath + "/decay");
                if (light.shadowBias.has_value()) { checkRange(*light.shadowBias, -0.01, 0.01, lPath + "/shadowBias"); }
                if (light.shadowNormalBias.has_value()) { checkRange(*light.shadowNormalBias, 0.0, 1.0, lPath + "/shadowNormalBias"); }
            } else {
                throw Error("validation_error", "Invalid light3d", lPath);
            }
        }, *entity.light3d);
    }
    if (entity.decal3d.has_value()) {
        const auto dPath = entityPath + "/decal3d";
        if (utf16Length(entity.decal3d->assetId) < 1) { throw Error("validation_error", "Invalid decal assetId", dPath + "/assetId"); }
        if (utf16Length(entity.decal3d->receiverId) < 1) { throw Error("validation_error", "Invalid decal receiverId", dPath + "/receiverId"); }
        checkRange(entity.decal3d->size.x, 0.001, 1000.0, dPath + "/size/x");
        checkRange(entity.decal3d->size.y, 0.001, 1000.0, dPath + "/size/y");
        checkRange(entity.decal3d->size.z, 0.001, 1000.0, dPath + "/size/z");
        checkRange(entity.decal3d->opacity, 0.0, 1.0, dPath + "/opacity");
        checkIntRange(entity.decal3d->renderOrder, 0, 31, dPath + "/renderOrder");
    }
    if (entity.particles.has_value()) {
        const auto pPath = entityPath + "/particles";
        if (entity.particles->emitters.empty() || entity.particles->emitters.size() > 8) {
            throw Error("validation_error", "Invalid particle emitters count", pPath + "/emitters");
        }
        for (std::size_t i = 0; i < entity.particles->emitters.size(); ++i) {
            validateParticleEmitter(entity.particles->emitters[i], pPath + "/emitters/" + std::to_string(i));
        }
    }
}

void validateEntity2dComponents(const schema::NativeGame2dEntity& entity, const std::string& entityPath) {
    const auto& transform = entity.transform;
    checkFinite(transform.x, entityPath + "/transform");
    checkFinite(transform.y, entityPath + "/transform");
    checkFinite(transform.rotation, entityPath + "/transform");
    checkFinite(transform.scaleX, entityPath + "/transform");
    checkFinite(transform.scaleY, entityPath + "/transform");
    if (transform.scaleX == 0.0 || transform.scaleY == 0.0) {
        throw Error("validation_error", "Scale must be nonzero", entityPath + "/transform");
    }
    if (transform.scaleX < 0.0 || transform.scaleY < 0.0) {
        throw Error("validation_error", "Scale must be positive", entityPath + "/transform");
    }
    if (std::abs(transform.x) > 1000000.0 || std::abs(transform.y) > 1000000.0) {
        throw Error("validation_error", "Physics coordinate exceeds supported range", entityPath + "/transform");
    }
    if (entity.body2d.has_value()) {
        checkFinite(entity.body2d->velocity.x, entityPath + "/body2d/velocity/x");
        checkFinite(entity.body2d->velocity.y, entityPath + "/body2d/velocity/y");
        if (entity.body2d->gravityScale.has_value()) {
            checkFinite(*entity.body2d->gravityScale, entityPath + "/body2d/gravityScale");
        }
    }
    if (entity.collider2d.has_value()) {
        checkPositive(entity.collider2d->width, entityPath + "/collider2d/width");
        checkPositive(entity.collider2d->height, entityPath + "/collider2d/height");
        checkIntRange(entity.collider2d->category, 0, 4294967295LL, entityPath + "/collider2d/category");
        checkIntRange(entity.collider2d->mask, 0, 4294967295LL, entityPath + "/collider2d/mask");
    }
    if (entity.sprite.has_value()) {
        if (utf16Length(entity.sprite->assetId) < 1) {
            throw Error("validation_error", "Invalid sprite assetId", entityPath + "/sprite/assetId");
        }
        checkPositive(entity.sprite->width, entityPath + "/sprite/width");
        checkPositive(entity.sprite->height, entityPath + "/sprite/height");
        if (entity.sprite->frame.has_value()) {
            validateSpriteFrame(*entity.sprite->frame, entityPath + "/sprite/frame");
        }
        if (entity.sprite->opacity.has_value()) {
            checkRange(*entity.sprite->opacity, 0.0, 1.0, entityPath + "/sprite/opacity");
        }
    }
    if (entity.animator.has_value()) {
        const auto aPath = entityPath + "/animator";
        if (entity.animator->frames.empty()) {
            throw Error("validation_error", "Animator requires at least one frame", aPath + "/frames");
        }
        for (const auto& frame : entity.animator->frames) {
            validateSpriteFrame(frame, aPath + "/frames");
        }
        if (entity.animator->ticksPerFrame <= 0) {
            throw Error("validation_error", "Animator ticksPerFrame must be positive", aPath + "/ticksPerFrame");
        }
        if (entity.animator->clips.has_value()) {
            for (const auto& [clipName, clip] : *entity.animator->clips) {
                if (utf16Length(clipName) < 1 || clip.frames.empty() || clip.ticksPerFrame <= 0) {
                    throw Error("validation_error", "Invalid 2D animator clip", aPath + "/clips");
                }
                for (const auto& frame : clip.frames) {
                    validateSpriteFrame(frame, aPath + "/clips");
                }
            }
        }
    }
    if (entity.tilemap.has_value()) {
        const auto tPath = entityPath + "/tilemap";
        if (utf16Length(entity.tilemap->assetId) < 1) {
            throw Error("validation_error", "Invalid tilemap assetId", tPath + "/assetId");
        }
        for (const auto& tile : entity.tilemap->tiles) {
            checkFinite(tile.x, tPath + "/tiles");
            checkFinite(tile.y, tPath + "/tiles");
            checkPositive(tile.width, tPath + "/tiles");
            checkPositive(tile.height, tPath + "/tiles");
            if (tile.frame.has_value()) {
                validateSpriteFrame(*tile.frame, tPath + "/tiles");
            }
        }
        if (entity.tilemap->category.has_value()) {
            checkIntRange(*entity.tilemap->category, 0, 4294967295LL, tPath + "/category");
        }
        if (entity.tilemap->mask.has_value()) {
            checkIntRange(*entity.tilemap->mask, 0, 4294967295LL, tPath + "/mask");
        }
    }
    if (entity.camera2d.has_value()) {
        validateCamera2d(*entity.camera2d, entityPath + "/camera2d");
    }
    if (entity.light2d.has_value()) {
        const auto lPath = entityPath + "/light2d";
        if (!isValidHexColor(entity.light2d->color)) {
            throw Error("validation_error", "Invalid 2D light color", lPath + "/color");
        }
        checkRange(entity.light2d->intensity, 0.0, 4.0, lPath + "/intensity");
        checkPositive(entity.light2d->radius, lPath + "/radius");
        checkRange(entity.light2d->falloff, 0.5, 4.0, lPath + "/falloff");
        if (entity.light2d->offset.has_value()) {
            checkFinite(entity.light2d->offset->x, lPath + "/offset/x");
            checkFinite(entity.light2d->offset->y, lPath + "/offset/y");
        }
    }
    if (entity.gameplay.has_value()) {
        validateGameplay(*entity.gameplay, entityPath + "/gameplay");
    }
    if (entity.playerSpawn.has_value()) {
        validatePlayerSpawn(*entity.playerSpawn, entityPath + "/playerSpawn");
    }
    if (entity.replication.has_value()) {
        validateReplication(*entity.replication, entityPath + "/replication");
    }
}

void validateEntities3d(
    const std::vector<schema::NativeGameEntity>& entities,
    const Index& prefabs,
    const Index& scripts,
    const Index& assets,
    const Index& physicsMaterials,
    const std::string& path) {
    std::unordered_map<std::string_view, std::size_t> ids;
    ids.reserve(entities.size());
    for (std::size_t i = 0; i < entities.size(); ++i) {
        const auto& id = entities[i].id;
        if (!isValidGameId(id)) {
            throw Error("validation_error", "Invalid entity id: " + id, path + "/" + std::to_string(i) + "/id");
        }
        if (!ids.emplace(id, i).second) {
            throw Error("validation_error", "Duplicate id: " + id, path + "/" + std::to_string(i) + "/id");
        }
    }
    std::unordered_map<std::string, std::vector<std::string>> parents;
    for (std::size_t i = 0; i < entities.size(); ++i) {
        checkCancellation();
        const auto& entity = entities[i];
        const auto entityPath = path + "/" + std::to_string(i);
        if (utf16Length(entity.name) > 256) {
            throw Error("validation_error", "Entity name exceeds limit", entityPath + "/name");
        }
        if (entity.parentId.has_value()) {
            const auto& parent = *entity.parentId;
            if (!isValidGameId(parent) || !ids.contains(parent)) {
                throw Error("validation_error", "Parent does not exist: " + parent, entityPath + "/parentId");
            }
            parents[entity.id].push_back(parent);
        }
        if (entity.prefabId.has_value()) {
            if (!isValidGameId(*entity.prefabId) || !prefabs.contains(*entity.prefabId)) {
                throw Error("validation_error", "Prefab does not exist", entityPath + "/prefabId");
            }
        }
        if (entity.prefabOverrides.size() > 10000) {
            throw Error("validation_error", "Too many prefab overrides", entityPath + "/prefabOverrides");
        }
        validatePropsKeys(entity.props, entityPath + "/props");
        validateBehaviors(entity.behaviors, scripts, entityPath + "/behaviors");
        if (entity.assetIds.size() > 128) {
            throw Error("validation_error", "Too many asset references", entityPath + "/assetIds");
        }
        for (const auto& asset : entity.assetIds) {
            if (!isValidGameId(asset) || !assets.contains(asset)) {
                throw Error("validation_error", "Asset does not exist", entityPath + "/assetIds");
            }
        }
        validateEntity3dComponents(entity, physicsMaterials, entityPath);
    }
    acyclic(parents, "Entity hierarchy");
    validatePhysics3d(entities, ids, path, [](const schema::NativeGameEntity& e) -> const schema::NativeGameEntity& { return e; });
}

void validateEntities2d(
    const std::vector<schema::NativeGame2dEntity>& entities,
    const Index& prefabs,
    const Index& scripts,
    const Index& assets,
    const std::string& path) {
    std::unordered_map<std::string_view, std::size_t> ids;
    ids.reserve(entities.size());
    for (std::size_t i = 0; i < entities.size(); ++i) {
        const auto& id = entities[i].id;
        if (!isValidGameId(id)) {
            throw Error("validation_error", "Invalid entity id: " + id, path + "/" + std::to_string(i) + "/id");
        }
        if (!ids.emplace(id, i).second) {
            throw Error("validation_error", "Duplicate id: " + id, path + "/" + std::to_string(i) + "/id");
        }
    }
    std::unordered_map<std::string, std::vector<std::string>> parents;
    for (std::size_t i = 0; i < entities.size(); ++i) {
        checkCancellation();
        const auto& entity = entities[i];
        const auto entityPath = path + "/" + std::to_string(i);
        if (utf16Length(entity.name) > 256) {
            throw Error("validation_error", "Entity name exceeds limit", entityPath + "/name");
        }
        if (entity.parentId.has_value()) {
            const auto& parent = *entity.parentId;
            if (!isValidGameId(parent) || !ids.contains(parent)) {
                throw Error("validation_error", "Parent does not exist: " + parent, entityPath + "/parentId");
            }
            parents[entity.id].push_back(parent);
        }
        if (entity.prefabId.has_value()) {
            if (!isValidGameId(*entity.prefabId) || !prefabs.contains(*entity.prefabId)) {
                throw Error("validation_error", "Prefab does not exist", entityPath + "/prefabId");
            }
        }
        if (entity.prefabOverrides.size() > 10000) {
            throw Error("validation_error", "Too many prefab overrides", entityPath + "/prefabOverrides");
        }
        validatePropsKeys(entity.props, entityPath + "/props");
        validateBehaviors(entity.behaviors, scripts, entityPath + "/behaviors");
        if (entity.assetIds.size() > 128) {
            throw Error("validation_error", "Too many asset references", entityPath + "/assetIds");
        }
        for (const auto& asset : entity.assetIds) {
            if (!isValidGameId(asset) || !assets.contains(asset)) {
                throw Error("validation_error", "Asset does not exist", entityPath + "/assetIds");
            }
        }
        validateEntity2dComponents(entity, entityPath);
    }
    acyclic(parents, "Entity hierarchy");
    validatePhysics2d(entities, ids, path, [](const schema::NativeGame2dEntity& e) -> const schema::NativeGame2dEntity& { return e; });
}

template <typename DocT, typename EntityT, typename ValidateEntitiesFn>
void validateOverridesTyped(
    const DocT& doc,
    const std::vector<EntityT>& entities,
    const Index& prefabs,
    const std::unordered_map<std::string, Index>& prefabEntityIndexes,
    const Index& scripts,
    const Index& assets,
    const std::string& path,
    ValidateEntitiesFn&& validateEntitiesFn) {
    for (const auto& entity : entities) {
        if (entity.prefabOverrides.empty()) { continue; }
        if (!entity.prefabId.has_value()) {
            throw Error("validation_error", "Overrides require a prefab instance", path);
        }
        const auto& prefabId = *entity.prefabId;
        const auto& templateEntities = doc.prefabs[prefabs.at(prefabId)].entities;
        const auto& templateIds = prefabEntityIndexes.at(prefabId);
        std::unordered_set<std::string> targets;
        for (const auto& ov : entity.prefabOverrides) {
            if (!isValidGameId(ov.entityId) || !templateIds.contains(ov.entityId)) {
                throw Error("validation_error", "Override target does not exist", path);
            }
            if (!targets.insert(ov.entityId).second) {
                throw Error("validation_error", "Duplicate override target", path);
            }
            EntityT candidate = applyOverrideTyped(templateEntities[templateIds.at(ov.entityId)], ov);
            // Reference and transform validation is shared with ordinary entities.
            // Parent topology belongs to the intact template, not this field-only candidate.
            candidate.parentId.reset();
            candidate.prefabOverrides.clear();
            std::vector<EntityT> single{std::move(candidate)};
            validateEntitiesFn(single, prefabs, scripts, assets, path);
        }
    }
}

std::size_t validateDocument3dTyped(const schema::NativeGame3dDocument& doc) {
    checkCancellation();
    if (doc.schemaVersion != 4) {
        throw Error("validation_error", "Unexpected schema version", "/schemaVersion");
    }
    if (doc.engine != "native-cpp-1") {
        throw Error("validation_error", "Unexpected engine", "/engine");
    }
    if (doc.dimension != "3d") {
        throw Error("validation_error", "Unexpected dimension", "/dimension");
    }
    if (!isValidGameId(doc.id)) {
        throw Error("validation_error", "Invalid document id", "/id");
    }
    const std::size_t titleLen = utf16Length(doc.title);
    if (titleLen < 1 || titleLen > 256) {
        throw Error("validation_error", "Invalid document title", "/title");
    }
    checkIntRange(doc.revision, 0, kMaxSafeInteger, "/revision");
    if (!isValidGameId(doc.initialSceneId)) {
        throw Error("validation_error", "Invalid initialSceneId", "/initialSceneId");
    }
    if (doc.gravity.has_value()) {
        for (const double g : *doc.gravity) {
            checkRange(g, -1000.0, 1000.0, "/gravity");
        }
    }
    if (doc.scenes.empty() || doc.scenes.size() > 1024) {
        throw Error("validation_error", "Invalid scenes count", "/scenes");
    }
    if (doc.prefabs.size() > 10000) {
        throw Error("validation_error", "Too many prefabs", "/prefabs");
    }

    for (std::size_t i = 0; i < doc.scenes.size(); ++i) {
        if (doc.scenes[i].entities.size() > kMax3dEntities) {
            throw Error("resource_limit", "Expanded scene exceeds entity budget", "/scenes/" + std::to_string(i) + "/entities");
        }
    }

    const std::size_t approxBytes = estimateDocumentBytes(doc);
    if (approxBytes > kMaxDocumentBytes) {
        throw Error("resource_limit", "Normalized document exceeds 4 MiB budget");
    }

    Index scenes;
    scenes.reserve(doc.scenes.size());
    for (std::size_t i = 0; i < doc.scenes.size(); ++i) {
        const auto& scene = doc.scenes[i];
        const auto sPath = "/scenes/" + std::to_string(i);
        if (!isValidGameId(scene.id)) {
            throw Error("validation_error", "Invalid scene id", sPath + "/id");
        }
        if (!scenes.emplace(scene.id, i).second) {
            throw Error("validation_error", "Duplicate id: " + scene.id, sPath + "/id");
        }
        if (utf16Length(scene.name) > 256) {
            throw Error("validation_error", "Scene name exceeds limit", sPath + "/name");
        }
        if (scene.gravity.has_value()) {
            for (const double g : *scene.gravity) {
                checkRange(g, -1000.0, 1000.0, sPath + "/gravity");
            }
        }
        if (scene.environment.has_value()) {
            validateEnvironment3d(*scene.environment, sPath + "/environment");
        }
        if (scene.activeCameraId.has_value() && !isValidGameId(*scene.activeCameraId)) {
            throw Error("validation_error", "Invalid activeCameraId", sPath + "/activeCameraId");
        }
    }

    Index prefabs;
    prefabs.reserve(doc.prefabs.size());
    for (std::size_t i = 0; i < doc.prefabs.size(); ++i) {
        const auto& prefab = doc.prefabs[i];
        const auto pPath = "/prefabs/" + std::to_string(i);
        if (!isValidGameId(prefab.id)) {
            throw Error("validation_error", "Invalid prefab id", pPath + "/id");
        }
        if (!prefabs.emplace(prefab.id, i).second) {
            throw Error("validation_error", "Duplicate id: " + prefab.id, pPath + "/id");
        }
        if (utf16Length(prefab.name) > 256) {
            throw Error("validation_error", "Prefab name exceeds limit", pPath + "/name");
        }
        if (prefab.entities.empty() || prefab.entities.size() > 10000) {
            throw Error("validation_error", "Invalid prefab entities count", pPath + "/entities");
        }
    }

    const Index scripts = validateScripts(doc.scripts);
    const Index assets = validateAssets3d(doc.assets);
    const Index physicsMaterials = validatePhysicsMaterials3d(doc.physicsMaterials);
    validateInputActions(doc.inputActions);
    validateHudWidgets(doc.hud);
    if (doc.multiplayer.has_value()) {
        validateMultiplayerConfig(*doc.multiplayer);
    }
    if (doc.touchControls.has_value()) {
        validateTouchControls(*doc.touchControls);
    }

    if (!scenes.contains(doc.initialSceneId)) {
        throw Error("validation_error", "Initial scene does not exist", "/initialSceneId");
    }

    const auto validateEntities3dBound = [&](
        const std::vector<schema::NativeGameEntity>& ents,
        const Index& prefabsIdx,
        const Index& scriptsIdx,
        const Index& assetsIdx,
        const std::string& path) {
        validateEntities3d(ents, prefabsIdx, scriptsIdx, assetsIdx, physicsMaterials, path);
    };

    std::unordered_map<std::string, std::vector<std::string>> dependencies;
    std::unordered_map<std::string, Index> prefabEntityIndexes;
    for (std::size_t i = 0; i < doc.prefabs.size(); ++i) {
        const auto& prefab = doc.prefabs[i];
        validateEntities3d(prefab.entities, prefabs, scripts, assets, physicsMaterials, "/prefabs/" + std::to_string(i) + "/entities");
        auto& edges = dependencies[prefab.id];
        Index entityIdx;
        entityIdx.reserve(prefab.entities.size());
        for (std::size_t j = 0; j < prefab.entities.size(); ++j) {
            const auto& entity = prefab.entities[j];
            entityIdx.emplace(entity.id, j);
            if (entity.prefabId.has_value()) {
                edges.push_back(*entity.prefabId);
            }
        }
        prefabEntityIndexes.emplace(prefab.id, std::move(entityIdx));
    }
    acyclic(dependencies, "Prefab dependency");

    for (const auto& prefab : doc.prefabs) {
        validateOverridesTyped(doc, prefab.entities, prefabs, prefabEntityIndexes, scripts, assets, "/prefabs", validateEntities3dBound);
    }
    for (const auto& scene : doc.scenes) {
        validateOverridesTyped(doc, scene.entities, prefabs, prefabEntityIndexes, scripts, assets, "/scenes", validateEntities3dBound);
    }
    for (std::size_t i = 0; i < doc.scenes.size(); ++i) {
        validateEntities3d(doc.scenes[i].entities, prefabs, scripts, assets, physicsMaterials, "/scenes/" + std::to_string(i) + "/entities");
    }

    if (doc.presentation.has_value()) {
        validatePresentation(*doc.presentation);
    }
    if (doc.ui.has_value()) {
        validateUiTree(*doc.ui, doc, assets);
    }
    if (doc.camera.has_value()) {
        validateCamera3d(*doc.camera);
    }

    const auto* firstPersonCamera = doc.camera.has_value()
        ? std::get_if<schema::NativeGameFirstPersonCamera>(&*doc.camera)
        : nullptr;

    schema::NativeGameFixedCamera fallbackCamera;
    fallbackCamera.position = {0.0, 0.0, 0.0};
    fallbackCamera.target = {0.0, 0.0, -1.0};
    fallbackCamera.up = Vec3{0.0, 1.0, 0.0};
    fallbackCamera.fov = 60.0;

    // Admission and every transaction must prove every scene is usable before commit.
    for (const auto& scene : doc.scenes) {
        const auto expanded = resolvePrefabsTypedConcrete<schema::NativeGame3dDocument, RuntimeEntity3D>(
            doc, scene.id, kMax3dEntities);
        if (expanded.size() > kMax3dEntities) {
            throw Error("resource_limit", "Visual hierarchy entity budget exceeded");
        }

        std::unordered_map<std::string_view, std::size_t> ids;
        ids.reserve(expanded.size());
        for (std::size_t i = 0; i < expanded.size(); ++i) {
            if (!ids.emplace(expanded[i].authored.id, i).second) {
                throw Error("validation_error", "Duplicate id: " + expanded[i].authored.id,
                            "/scenes/expanded/" + std::to_string(i) + "/id");
            }
        }
        validatePhysics3d(expanded, ids, "/scenes/expanded",
                          [](const RuntimeEntity3D& e) -> const schema::NativeGameEntity& { return e.authored; });
        if (scene.joints.has_value()) {
            validateSceneJoints3d(*scene.joints, expanded, ids, "/scenes/joints");
        }
        validateScenePlayerSpawns(doc.multiplayer, expanded);

        std::vector<std::vector<std::size_t>> children(expanded.size());
        std::vector<bool> receiverHasModel(expanded.size(), false);
        std::vector<bool> visited(expanded.size(), false);
        for (std::size_t i = 0; i < expanded.size(); ++i) {
            if (expanded[i].authored.parentId.has_value()) {
                children[ids.at(*expanded[i].authored.parentId)].push_back(i);
            }
        }
        for (std::size_t start = 0; start < expanded.size(); ++start) {
            if (visited[start]) { continue; }
            std::vector<std::pair<std::size_t, bool>> pending{{start, false}};
            while (!pending.empty()) {
                const auto [current, leaving] = pending.back();
                pending.pop_back();
                if (leaving) {
                    const auto& entity = expanded[current].authored;
                    receiverHasModel[current] = entity.visual.has_value() &&
                        std::holds_alternative<schema::NativeGameVisualModel>(*entity.visual);
                    for (const auto child : children[current]) {
                        receiverHasModel[current] = receiverHasModel[current] || receiverHasModel[child];
                    }
                } else if (!visited[current]) {
                    visited[current] = true;
                    pending.emplace_back(current, true);
                    for (const auto child : children[current]) {
                        pending.emplace_back(child, false);
                    }
                }
            }
        }

        std::size_t lights = 0, localShadows = 0, directionalShadows = 0, decals = 0, emitters = 0;
        bool cameraTargetFound = (firstPersonCamera == nullptr);
        for (const auto& item : expanded) {
            const auto& entity = item.authored;
            if (!cameraTargetFound && entity.id == firstPersonCamera->targetId) {
                cameraTargetFound = true;
            }
            if ((entity.light3d.has_value() || entity.particles.has_value() || entity.decal3d.has_value() ||
                 entity.animator3d.has_value() || visualHasMaterialOrShadow3d(entity.visual)) &&
                !scene.environment.has_value()) {
                throw Error("validation_error", "Authored 3D presentation requires an explicit environment", "/scenes/environment");
            }
            if (entity.visual.has_value()) {
                if (const auto* model = std::get_if<schema::NativeGameVisualModel>(&*entity.visual)) {
                    if (!assets.contains(model->assetId) ||
                        doc.assets[assets.at(model->assetId)].kind != schema::NativeGameAssetKind::Model) {
                        throw Error("validation_error", "Model visual requires a model asset", "/scenes/expanded/visual/assetId");
                    }
                    if (model->cameraRelative.value_or(false) && (physical3d(entity) || entity.parentId.has_value())) {
                        throw Error("validation_error", "Camera-relative models must be nonphysical roots", "/scenes/expanded/visual/cameraRelative");
                    }
                }
            }
            if (entity.light3d.has_value()) {
                ++lights;
                if (const auto* dir = std::get_if<schema::NativeGameLight3DDirectional>(&*entity.light3d)) {
                    if (dir->castShadow) { ++directionalShadows; }
                } else if (const auto* pt = std::get_if<schema::NativeGameLight3DPoint>(&*entity.light3d)) {
                    if (pt->castShadow.value_or(false)) { ++localShadows; }
                }
                if (!scene.environment.has_value()) {
                    throw Error("validation_error", "Authored 3D lights require an environment", "/scenes/environment");
                }
            }
            if (entity.particles.has_value()) {
                emitters += entity.particles->emitters.size();
                std::unordered_set<std::string_view> emitterIds;
                emitterIds.reserve(entity.particles->emitters.size());
                for (std::size_t ei = 0; ei < entity.particles->emitters.size(); ++ei) {
                    const auto& eid = entity.particles->emitters[ei].id;
                    if (!emitterIds.insert(eid).second) {
                        throw Error("validation_error", "Duplicate id: " + eid,
                                    "/scenes/expanded/particles/emitters/" + std::to_string(ei) + "/id");
                    }
                }
            }
            if (entity.decal3d.has_value()) {
                ++decals;
                const auto& receiver = entity.decal3d->receiverId;
                const auto foundReceiver = ids.find(receiver);
                if (foundReceiver == ids.end() || !receiverHasModel[foundReceiver->second]) {
                    throw Error("validation_error", "Decal receiver must contain a model in this scene", "/scenes/expanded/decal3d/receiverId");
                }
                const auto& image = entity.decal3d->assetId;
                if (!assets.contains(image) || doc.assets[assets.at(image)].kind != schema::NativeGameAssetKind::Image) {
                    throw Error("validation_error", "Decal requires an image asset", "/scenes/expanded/decal3d/assetId");
                }
            }
            if (entity.animator3d.has_value()) {
                const auto& animator = *entity.animator3d;
                const bool hasModel = entity.visual.has_value() &&
                    std::holds_alternative<schema::NativeGameVisualModel>(*entity.visual);
                if (!hasModel || animator.clips.size() > 64 || !animator.clips.contains(animator.initialClip)) {
                    throw Error("validation_error", "Model animator requires a valid initial clip", "/scenes/expanded/animator3d");
                }
            }
        }
        if (lights > 32 || localShadows > 4 || directionalShadows > 1 || decals > 32 || emitters > 1024) {
            throw Error("resource_limit", "3D scene presentation budget exceeded", "/scenes/expanded");
        }
        if (scene.activeCameraId.has_value()) {
            const auto& selected = *scene.activeCameraId;
            const auto foundCam = ids.find(selected);
            if (foundCam == ids.end() || !expanded[foundCam->second].authored.camera3d.has_value()) {
                throw Error("validation_error", "Active camera must name a camera3d entity", "/scenes/activeCameraId");
            }
            const auto& projection = expanded[foundCam->second].authored.camera3d->projection;
            if (projection.near >= projection.far) {
                throw Error("validation_error", "Camera far plane must exceed near plane", "/scenes/activeCameraId");
            }
            const schema::NativeGameEntity* cursor = &expanded[foundCam->second].authored;
            while (true) {
                if (isCameraRelative3d(*cursor)) {
                    throw Error("validation_error", "Active camera cannot depend on a camera-relative branch", "/scenes/activeCameraId");
                }
                if (!cursor->parentId.has_value()) { break; }
                cursor = &expanded[ids.at(*cursor->parentId)].authored;
            }
        }
        resolveVisualHierarchy3DTyped(expanded, fallbackCamera, scene.activeCameraId.value_or(std::string{}));
        if (scene.environment.has_value() && scene.environment->sky.has_value()) {
            if (const auto* procSky = std::get_if<schema::NativeGameEnvironment3DSkyProcedural>(&*scene.environment->sky)) {
                if (procSky->sunEntityId.has_value()) {
                    const auto foundSun = ids.find(*procSky->sunEntityId);
                    if (foundSun == ids.end() ||
                        !expanded[foundSun->second].authored.light3d.has_value() ||
                        !std::holds_alternative<schema::NativeGameLight3DDirectional>(*expanded[foundSun->second].authored.light3d)) {
                        throw Error("validation_error", "Procedural sky sun must name a directional light", "/scenes/environment/sky/sunEntityId");
                    }
                }
            }
        }
        if (!cameraTargetFound) {
            throw Error("validation_error", "First-person camera target does not exist in scene", "/camera/targetId");
        }
    }

    return approxBytes;
}

std::size_t validateDocument2dTyped(const schema::NativeGame2dDocument& doc) {
    checkCancellation();
    if (doc.schemaVersion != 5) {
        throw Error("validation_error", "Unexpected schema version", "/schemaVersion");
    }
    if (doc.engine != "native-cpp-1") {
        throw Error("validation_error", "Unexpected engine", "/engine");
    }
    if (doc.dimension != "2d") {
        throw Error("validation_error", "Unexpected dimension", "/dimension");
    }
    if (!isValidGameId(doc.id)) {
        throw Error("validation_error", "Invalid document id", "/id");
    }
    const std::size_t titleLen = utf16Length(doc.title);
    if (titleLen < 1 || titleLen > 256) {
        throw Error("validation_error", "Invalid document title", "/title");
    }
    checkIntRange(doc.revision, 0, kMaxSafeInteger, "/revision");
    if (!isValidGameId(doc.initialSceneId)) {
        throw Error("validation_error", "Invalid initialSceneId", "/initialSceneId");
    }
    checkFinite(doc.gravity.x, "/gravity/x");
    checkFinite(doc.gravity.y, "/gravity/y");
    if (doc.healthEntityId.has_value() && !isValidGameId(*doc.healthEntityId)) {
        throw Error("validation_error", "Invalid healthEntityId", "/healthEntityId");
    }
    if (doc.scenes.empty() || doc.scenes.size() > 1024) {
        throw Error("validation_error", "Invalid scenes count", "/scenes");
    }
    if (doc.prefabs.size() > 10000) {
        throw Error("validation_error", "Too many prefabs", "/prefabs");
    }
    if (doc.backgrounds.size() > 128) {
        throw Error("validation_error", "Too many backgrounds", "/backgrounds");
    }

    for (std::size_t i = 0; i < doc.scenes.size(); ++i) {
        if (doc.scenes[i].entities.size() > kMax2dEntities) {
            throw Error("resource_limit", "2D entity capacity exceeded", "/scenes/" + std::to_string(i) + "/entities");
        }
    }

    const std::size_t approxBytes = estimateDocumentBytes(doc);
    if (approxBytes > kMaxDocumentBytes) {
        throw Error("resource_limit", "Normalized document exceeds 4 MiB budget");
    }

    Index scenes;
    scenes.reserve(doc.scenes.size());
    for (std::size_t i = 0; i < doc.scenes.size(); ++i) {
        const auto& scene = doc.scenes[i];
        const auto sPath = "/scenes/" + std::to_string(i);
        if (!isValidGameId(scene.id)) {
            throw Error("validation_error", "Invalid scene id", sPath + "/id");
        }
        if (!scenes.emplace(scene.id, i).second) {
            throw Error("validation_error", "Duplicate id: " + scene.id, sPath + "/id");
        }
        if (utf16Length(scene.name) > 256) {
            throw Error("validation_error", "Scene name exceeds limit", sPath + "/name");
        }
        if (scene.gravity.has_value()) {
            checkFinite(scene.gravity->x, sPath + "/gravity/x");
            checkFinite(scene.gravity->y, sPath + "/gravity/y");
        }
        if (scene.lighting.has_value()) {
            validateLighting2d(*scene.lighting, sPath + "/lighting");
        }
        if (scene.backgrounds.has_value() && scene.backgrounds->size() > 128) {
            throw Error("validation_error", "Too many scene backgrounds", sPath + "/backgrounds");
        }
    }

    Index prefabs;
    prefabs.reserve(doc.prefabs.size());
    for (std::size_t i = 0; i < doc.prefabs.size(); ++i) {
        const auto& prefab = doc.prefabs[i];
        const auto pPath = "/prefabs/" + std::to_string(i);
        if (!isValidGameId(prefab.id)) {
            throw Error("validation_error", "Invalid prefab id", pPath + "/id");
        }
        if (!prefabs.emplace(prefab.id, i).second) {
            throw Error("validation_error", "Duplicate id: " + prefab.id, pPath + "/id");
        }
        if (utf16Length(prefab.name) > 256) {
            throw Error("validation_error", "Prefab name exceeds limit", pPath + "/name");
        }
        if (prefab.entities.empty() || prefab.entities.size() > 10000) {
            throw Error("validation_error", "Invalid prefab entities count", pPath + "/entities");
        }
    }

    const Index scripts = validateScripts(doc.scripts);
    const Index assets = validateAssets2d(doc.assets);
    validateInputActions(doc.inputActions);
    validateHudWidgets(doc.hud);
    if (doc.multiplayer.has_value()) {
        validateMultiplayerConfig(*doc.multiplayer);
    }
    if (doc.touchControls.has_value()) {
        validateTouchControls(*doc.touchControls);
    }

    if (doc.camera2d.has_value()) {
        validateCamera2d(*doc.camera2d, "/camera2d");
    }
    if (doc.lighting.has_value()) {
        validateLighting2d(*doc.lighting, "/lighting");
    }

    if (!scenes.contains(doc.initialSceneId)) {
        throw Error("validation_error", "Initial scene does not exist", "/initialSceneId");
    }

    std::unordered_map<std::string, std::vector<std::string>> dependencies;
    std::unordered_map<std::string, Index> prefabEntityIndexes;
    for (std::size_t i = 0; i < doc.prefabs.size(); ++i) {
        const auto& prefab = doc.prefabs[i];
        validateEntities2d(prefab.entities, prefabs, scripts, assets, "/prefabs/" + std::to_string(i) + "/entities");
        auto& edges = dependencies[prefab.id];
        Index entityIdx;
        entityIdx.reserve(prefab.entities.size());
        for (std::size_t j = 0; j < prefab.entities.size(); ++j) {
            const auto& entity = prefab.entities[j];
            entityIdx.emplace(entity.id, j);
            if (entity.prefabId.has_value()) {
                edges.push_back(*entity.prefabId);
            }
        }
        prefabEntityIndexes.emplace(prefab.id, std::move(entityIdx));
    }
    acyclic(dependencies, "Prefab dependency");

    for (const auto& prefab : doc.prefabs) {
        validateOverridesTyped(doc, prefab.entities, prefabs, prefabEntityIndexes, scripts, assets, "/prefabs", validateEntities2d);
    }
    for (const auto& scene : doc.scenes) {
        validateOverridesTyped(doc, scene.entities, prefabs, prefabEntityIndexes, scripts, assets, "/scenes", validateEntities2d);
    }
    for (std::size_t i = 0; i < doc.scenes.size(); ++i) {
        validateEntities2d(doc.scenes[i].entities, prefabs, scripts, assets, "/scenes/" + std::to_string(i) + "/entities");
    }

    const auto requireImage = [&](const std::string& assetId) {
        if (!assets.contains(assetId) || doc.assets[assets.at(assetId)].kind != schema::NativeGameAssetKind::Image) {
            throw Error("validation_error", "2D visual requires an image asset", "/assets");
        }
    };
    for (std::size_t i = 0; i < doc.backgrounds.size(); ++i) {
        validateBackgroundLayer2d(doc.backgrounds[i], doc, assets, "/backgrounds/" + std::to_string(i));
    }
    for (std::size_t si = 0; si < doc.scenes.size(); ++si) {
        if (doc.scenes[si].backgrounds.has_value()) {
            for (std::size_t bi = 0; bi < doc.scenes[si].backgrounds->size(); ++bi) {
                validateBackgroundLayer2d(
                    (*doc.scenes[si].backgrounds)[bi], doc, assets,
                    "/scenes/" + std::to_string(si) + "/backgrounds/" + std::to_string(bi));
            }
        }
        for (const auto& entity : doc.scenes[si].entities) {
            if (entity.sprite.has_value()) { requireImage(entity.sprite->assetId); }
            if (entity.tilemap.has_value()) { requireImage(entity.tilemap->assetId); }
        }
    }
    for (const auto& prefab : doc.prefabs) {
        for (const auto& entity : prefab.entities) {
            if (entity.sprite.has_value()) { requireImage(entity.sprite->assetId); }
            if (entity.tilemap.has_value()) { requireImage(entity.tilemap->assetId); }
        }
    }

    const std::string healthTarget = doc.healthEntityId.value_or(std::string{});
    bool healthTargetFound = healthTarget.empty();
    const schema::NativeGame2dVector defaultGravity =
        doc.omittedFields_.test(schema::NativeGame2dDocument::kOmitted_gravity)
            ? schema::NativeGame2dVector{.x = 0.0, .y = -9.81}
            : doc.gravity;

    // Admission and every transaction must prove every scene is usable before commit.
    for (const auto& scene : doc.scenes) {
        const auto expanded = resolvePrefabsTypedConcrete<schema::NativeGame2dDocument, RuntimeEntity2D>(
            doc, scene.id, kMax2dEntities);
        if (expanded.size() > kMax2dEntities) {
            throw Error("resource_limit", "2D entity capacity exceeded");
        }

        std::unordered_map<std::string_view, std::size_t> ids;
        ids.reserve(expanded.size());
        for (std::size_t i = 0; i < expanded.size(); ++i) {
            if (!ids.emplace(expanded[i].authored.id, i).second) {
                throw Error("validation_error", "Duplicate id: " + expanded[i].authored.id,
                            "/scenes/expanded/" + std::to_string(i) + "/id");
            }
        }
        validatePhysics2d(expanded, ids, "/scenes/expanded",
                          [](const RuntimeEntity2D& e) -> const schema::NativeGame2dEntity& { return e.authored; });
        validateScenePlayerSpawns(doc.multiplayer, expanded);

        const schema::NativeGame2dVector gravity = scene.gravity.value_or(defaultGravity);
        // Construct the same spatial backend before commit so resource limits,
        // translated coordinates and tile indexing cannot drift from admission.
        const World2D admitted(expanded, gravity);

        for (const auto& item : expanded) {
            const auto& entity = item.authored;
            if (!healthTargetFound && entity.id == healthTarget) {
                healthTargetFound = true;
            }
            if (entity.sprite.has_value()) {
                const auto& assetId = entity.sprite->assetId;
                if (!assets.contains(assetId) || doc.assets[assets.at(assetId)].kind != schema::NativeGameAssetKind::Image) {
                    throw Error("validation_error", "Expanded 2D visual requires an image asset", "/assets");
                }
            }
            if (entity.tilemap.has_value()) {
                const auto& assetId = entity.tilemap->assetId;
                if (!assets.contains(assetId) || doc.assets[assets.at(assetId)].kind != schema::NativeGameAssetKind::Image) {
                    throw Error("validation_error", "Expanded 2D visual requires an image asset", "/assets");
                }
            }
        }
    }

    if (!healthTargetFound) {
        throw Error("validation_error", "Health entity does not exist", "/healthEntityId");
    }

    return approxBytes;
}

struct ValidatedTypedDocument {
    schema::NativeGameDocument document;
    std::size_t approxBytes = 0;
};

ValidatedTypedDocument validateDocumentTypedWithSize(schema::NativeGameDocument doc) {
    if (const auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
        const std::size_t approxBytes = validateDocument3dTyped(*doc3d);
        return ValidatedTypedDocument{std::move(doc), approxBytes};
    }
    if (const auto* doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
        const std::size_t approxBytes = validateDocument2dTyped(*doc2d);
        return ValidatedTypedDocument{std::move(doc), approxBytes};
    }
    throw Error("validation_error", "Unsupported document dimension");
}

struct ValidatedJsonDocument {
    Json normalized;
    schema::NativeGameDocument typed;
    std::size_t serializedBytes = 0;
};

ValidatedJsonDocument validateDocumentJsonWithSize(Json rawDocument) {
    const auto densityOmittedMass = collectDensityOmittedMassLocations(rawDocument);
    Json normalized = normalizeSchema(documentSchema(), std::move(rawDocument));
    const std::size_t serializedBytes = normalized.dump().size();
    if (serializedBytes > kMaxDocumentBytes) {
        throw Error("resource_limit", "Normalized document exceeds 4 MiB budget");
    }
    auto typed = decodeValidatedDocument(normalized);
    if (auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&typed)) {
        applyDensityOmittedMassLocations(*doc3d, densityOmittedMass);
    }
    auto validated = validateDocumentTypedWithSize(std::move(typed));
    return ValidatedJsonDocument{std::move(normalized), std::move(validated.document), serializedBytes};
}

// --- Component Attachment Validation ---

using schema::components::AuthoredComponentId;
using schema::components::ComponentDescriptor;
using schema::components::ComponentFlags;
using schema::components::hasFlag;

bool isComponentAttached3d(const schema::NativeGameEntity& entity, AuthoredComponentId componentId) noexcept {
    switch (componentId) {
        case AuthoredComponentId::Body3D: return entity.body.has_value();
        case AuthoredComponentId::Collider3D: return entity.collider.has_value();
        case AuthoredComponentId::Character3D: return entity.character.has_value();
        case AuthoredComponentId::Visual3D: return entity.visual.has_value();
        case AuthoredComponentId::Camera3D: return entity.camera3d.has_value();
        case AuthoredComponentId::Animator3D: return entity.animator3d.has_value();
        case AuthoredComponentId::Light3D: return entity.light3d.has_value();
        case AuthoredComponentId::Decal3D: return entity.decal3d.has_value();
        case AuthoredComponentId::Particles3D: return entity.particles.has_value();
        case AuthoredComponentId::Gameplay: return entity.gameplay.has_value();
        case AuthoredComponentId::Props: return !entity.props.empty();
        case AuthoredComponentId::AssetRefs: return !entity.assetIds.empty();
        case AuthoredComponentId::Behaviors: return !entity.behaviors.empty();
        default: return false;
    }
}

bool isComponentAttached2d(const schema::NativeGame2dEntity& entity, AuthoredComponentId componentId) noexcept {
    switch (componentId) {
        case AuthoredComponentId::Body2D: return entity.body2d.has_value();
        case AuthoredComponentId::Collider2D: return entity.collider2d.has_value();
        case AuthoredComponentId::Sprite2D: return entity.sprite.has_value();
        case AuthoredComponentId::Animator2D: return entity.animator.has_value();
        case AuthoredComponentId::Tilemap2D: return entity.tilemap.has_value();
        case AuthoredComponentId::Camera2D: return entity.camera2d.has_value();
        case AuthoredComponentId::Light2D: return entity.light2d.has_value();
        case AuthoredComponentId::Gameplay: return entity.gameplay.has_value();
        case AuthoredComponentId::Props: return !entity.props.empty();
        case AuthoredComponentId::AssetRefs: return !entity.assetIds.empty();
        case AuthoredComponentId::Behaviors: return !entity.behaviors.empty();
        default: return false;
    }
}

ComponentAttachResult canAttachComponent3d(
    const schema::NativeGame3dDocument& doc3d,
    std::string_view sceneId,
    std::string_view entityId,
    const ComponentDescriptor& desc) {
    const schema::NativeGameScene* selectedScene = nullptr;
    for (const auto& scene : doc3d.scenes) {
        if (scene.id == sceneId) {
            selectedScene = &scene;
            break;
        }
    }
    if (!selectedScene) {
        return {false, "Scene does not exist"};
    }

    std::vector<RuntimeEntity3D> expanded;
    try {
        expanded = resolvePrefabsTypedConcrete<schema::NativeGame3dDocument, RuntimeEntity3D>(
            doc3d, std::string(sceneId), kMax3dEntities);
    } catch (const Error& err) {
        return {false, err.what()};
    }

    std::unordered_map<std::string_view, std::size_t> ids;
    ids.reserve(expanded.size());
    for (std::size_t i = 0; i < expanded.size(); ++i) {
        ids.emplace(expanded[i].authored.id, i);
    }
    const auto targetIt = ids.find(entityId);
    if (targetIt == ids.end()) {
        return {false, "Entity does not exist in expanded scene"};
    }

    const std::size_t targetIdx = targetIt->second;
    const auto& target = expanded[targetIdx].authored;
    const auto componentId = desc.id;

    if (isComponentAttached3d(target, componentId)) {
        return {false, std::string(desc.displayName) + " is already attached"};
    }

    if (hasFlag(desc.flags, ComponentFlags::RequiresEnvironment) && !selectedScene->environment.has_value()) {
        return {false, "Component requires scene.environment"};
    }

    if (componentId == AuthoredComponentId::Body3D && target.character.has_value()) {
        return {false, "Body3D cannot coexist with Character3D"};
    }
    if (componentId == AuthoredComponentId::Character3D && target.body.has_value()) {
        return {false, "Character3D cannot coexist with Body3D"};
    }

    if (componentId == AuthoredComponentId::Animator3D) {
        const bool hasModel = target.visual.has_value() &&
                              std::holds_alternative<schema::NativeGameVisualModel>(*target.visual);
        if (!hasModel) {
            return {false, "Animator3D requires a model Visual3D on the entity"};
        }
    }

    if (componentId == AuthoredComponentId::Light3D) {
        std::size_t lights = 0;
        for (const auto& entry : expanded) {
            if (entry.authored.light3d.has_value()) { ++lights; }
        }
        if (lights >= 32) {
            return {false, "3D scene light budget exceeded"};
        }
    }

    if (componentId == AuthoredComponentId::Decal3D) {
        std::size_t decals = 0;
        for (const auto& entry : expanded) {
            if (entry.authored.decal3d.has_value()) { ++decals; }
        }
        if (decals >= 32) {
            return {false, "3D scene decal budget exceeded"};
        }
    }

    if (hasFlag(desc.flags, ComponentFlags::PhysicsOwned)) {
        if (isCameraRelative3d(target)) {
            return {false, "Camera-relative entities cannot have physics components"};
        }
        for (const double s : target.transform.scale) {
            if (s != 1.0) { return {false, "Physics scale must be identity"}; }
        }
        for (const double p : target.transform.position) {
            if (!std::isfinite(p) || std::abs(p) > 1000000.0) {
                return {false, "Physics coordinate exceeds supported range"};
            }
        }
        if (componentId == AuthoredComponentId::Character3D && target.collider.has_value() &&
            std::holds_alternative<schema::NativeGameColliderOption1>(*target.collider)) {
            return {false, "Triangle mesh collider cannot be combined with Character3D"};
        }

        std::vector<bool> visited(expanded.size(), false);
        visited[targetIdx] = true;
        auto parentId = target.parentId;
        while (parentId.has_value()) {
            const auto it = ids.find(*parentId);
            if (it == ids.end() || visited[it->second]) { break; }
            visited[it->second] = true;
            const auto& anc = expanded[it->second].authored;
            if (physical3d(anc)) {
                return {false, "Physics entity cannot have a physical ancestor"};
            }
            if (!identityTransform3d(anc.transform)) {
                return {false, "Physics entity cannot have a non-identity transform ancestor"};
            }
            if (isCameraRelative3d(anc)) {
                return {false, "Physics entity cannot have a camera-relative ancestor"};
            }
            parentId = anc.parentId;
        }

        std::vector<std::vector<std::size_t>> children(expanded.size());
        for (std::size_t i = 0; i < expanded.size(); ++i) {
            const auto& entity = expanded[i].authored;
            if (entity.parentId.has_value()) {
                const auto it = ids.find(*entity.parentId);
                if (it != ids.end()) { children[it->second].push_back(i); }
            }
        }
        std::vector<bool> descVisited(expanded.size(), false);
        descVisited[targetIdx] = true;
        std::vector<std::size_t> stack = children[targetIdx];
        while (!stack.empty()) {
            const std::size_t idx = stack.back();
            stack.pop_back();
            if (descVisited[idx]) { continue; }
            descVisited[idx] = true;
            const auto& descEntity = expanded[idx].authored;
            if (physical3d(descEntity)) {
                return {false, "Cannot attach physics component to an ancestor of a physics entity"};
            }
            for (const std::size_t childIdx : children[idx]) {
                if (!descVisited[childIdx]) { stack.push_back(childIdx); }
            }
        }
    }

    return {true, {}};
}

ComponentAttachResult canAttachComponent2d(
    const schema::NativeGame2dDocument& doc2d,
    std::string_view sceneId,
    std::string_view entityId,
    const ComponentDescriptor& desc) {
    const schema::NativeGame2dScene* selectedScene = nullptr;
    for (const auto& scene : doc2d.scenes) {
        if (scene.id == sceneId) {
            selectedScene = &scene;
            break;
        }
    }
    if (!selectedScene) {
        return {false, "Scene does not exist"};
    }

    std::vector<RuntimeEntity2D> expanded;
    try {
        expanded = resolvePrefabsTypedConcrete<schema::NativeGame2dDocument, RuntimeEntity2D>(
            doc2d, std::string(sceneId), kMax2dEntities);
    } catch (const Error& err) {
        return {false, err.what()};
    }

    std::unordered_map<std::string_view, std::size_t> ids;
    ids.reserve(expanded.size());
    for (std::size_t i = 0; i < expanded.size(); ++i) {
        ids.emplace(expanded[i].authored.id, i);
    }
    const auto targetIt = ids.find(entityId);
    if (targetIt == ids.end()) {
        return {false, "Entity does not exist in expanded scene"};
    }

    const std::size_t targetIdx = targetIt->second;
    const auto& target = expanded[targetIdx].authored;
    const auto componentId = desc.id;

    if (isComponentAttached2d(target, componentId)) {
        return {false, std::string(desc.displayName) + " is already attached"};
    }

    const bool attachingSpatial =
        componentId == AuthoredComponentId::Body2D ||
        componentId == AuthoredComponentId::Collider2D ||
        componentId == AuthoredComponentId::Tilemap2D;
    const bool attachingNoRotScale =
        attachingSpatial || componentId == AuthoredComponentId::Camera2D;

    if (attachingNoRotScale) {
        if (isTransformed2d(target.transform)) {
            return {false, "2D physics or camera component cannot be attached to a rotated or scaled entity"};
        }
        if (!std::isfinite(target.transform.x) || !std::isfinite(target.transform.y) ||
            std::abs(target.transform.x) > 1000000.0 || std::abs(target.transform.y) > 1000000.0) {
            return {false, "2D physics coordinate exceeds supported range"};
        }
        double worldX = target.transform.x;
        double worldY = target.transform.y;
        std::vector<bool> visited(expanded.size(), false);
        visited[targetIdx] = true;
        auto parentId = target.parentId;
        while (parentId.has_value()) {
            const auto it = ids.find(*parentId);
            if (it == ids.end() || visited[it->second]) { break; }
            visited[it->second] = true;
            const auto& anc = expanded[it->second].authored;
            if (isTransformed2d(anc.transform)) {
                return {false, "2D physics or camera component cannot have a rotated or scaled ancestor"};
            }
            if (attachingSpatial && isMoving2d(anc)) {
                return {false, "2D physics component cannot have a moving or kinematic ancestor"};
            }
            worldX += anc.transform.x;
            worldY += anc.transform.y;
            parentId = anc.parentId;
        }
        if (attachingSpatial && (!std::isfinite(worldX) || !std::isfinite(worldY) ||
                                 std::abs(worldX) > 1000000.0 || std::abs(worldY) > 1000000.0)) {
            return {false, "2D composed world coordinate exceeds supported range"};
        }
    }

    return {true, {}};
}

// --- JSON Boundary Helpers for Legacy resolvePrefabs / validateAndExpandSpawnEntity ---

bool physicalJson(const Json& entity) {
    return entity.contains("body") || entity.contains("collider") || entity.contains("character");
}

Json applyOverrideJson(Json entity, const Json& overrides) {
    for (const auto& ov : overrides) {
        if (ov.at("entityId") != entity.at("id")) { continue; }
        for (auto field = ov.begin(); field != ov.end(); ++field) {
            if (field.key() == "entityId") { continue; }
            if (field.key() == "props") {
                for (auto property = field.value().begin(); property != field.value().end(); ++property) {
                    entity["props"][property.key()] = property.value();
                }
            } else {
                entity[field.key()] = field.value();
            }
        }
    }
    return entity;
}

const Json& entitySubSchema(bool is2D) {
    static const Json schema3d = [] {
        const auto& doc = documentSchema();
        Json s = doc.at("oneOf").at(0).at("properties").at("scenes").at("items").at("properties").at("entities").at("items");
        if (doc.contains("$defs")) { s["$defs"] = doc.at("$defs"); }
        return s;
    }();
    static const Json schema2d = [] {
        const auto& doc = documentSchema();
        Json s = doc.at("oneOf").at(1).at("properties").at("scenes").at("items").at("properties").at("entities").at("items");
        if (doc.contains("$defs")) { s["$defs"] = doc.at("$defs"); }
        return s;
    }();
    return is2D ? schema2d : schema3d;
}

// --- Typed Spawn Expansion ---

using AssetKindMap = std::unordered_map<std::string_view, schema::NativeGameAssetKind>;

void validateSpawnEntity3D(
    const schema::NativeGameEntity& entity,
    const AssetKindMap& /*assetKinds*/,
    const Index& physicsMaterials) {
    auto finite3 = [](const std::array<double, 3>& vec, const char* path) {
        for (const double value : vec) {
            if (!std::isfinite(value)) {
                throw Error("validation_error", "Transform vector must be finite", path);
            }
        }
    };
    finite3(entity.transform.position, "/spawn/transform/position");
    finite3(entity.transform.scale, "/spawn/transform/scale");
    validateQuaternionNormalized(entity.transform.rotation, "/spawn/transform/rotation");
    for (const double value : entity.transform.scale) {
        if (value == 0.0) {
            throw Error("validation_error", "Scale must be nonzero", "/spawn/transform/scale");
        }
    }
    if (physical3d(entity)) {
        if (entity.body.has_value() && entity.character.has_value()) {
            throw Error("validation_error", "Character and body cannot own the same transform", "/spawn");
        }
        for (const double scale : entity.transform.scale) {
            if (scale != 1.0) {
                throw Error("validation_error", "Physics scale must be identity", "/spawn/transform/scale");
            }
        }
        auto boundedVector = [&](const std::array<double, 3>& vector) {
            for (const double value : vector) {
                if (!std::isfinite(value) || std::abs(value) > 1000000.0) {
                    throw Error("validation_error", "Physics coordinate exceeds supported range", "/spawn");
                }
            }
        };
        boundedVector(entity.transform.position);
        if (entity.body.has_value()) {
            validateBody3dFields(*entity.body, entity.collider, physicsMaterials, "/spawn/body");
            boundedVector(entity.body->velocity);
        }
        if (entity.collider.has_value()) {
            if (const auto* primitive = std::get_if<schema::NativeGameColliderOption0>(&*entity.collider)) {
                for (const double ext : primitive->halfExtents) {
                    if (!std::isfinite(ext) || ext <= 0.0 || ext > 10000.0) {
                        throw Error("validation_error", "Collider halfExtents out of range", "/spawn/collider");
                    }
                }
                if (!std::isfinite(primitive->radius) || primitive->radius <= 0.0 || primitive->radius > 10000.0 ||
                    !std::isfinite(primitive->halfHeight) || primitive->halfHeight <= 0.0 || primitive->halfHeight > 10000.0) {
                    throw Error("validation_error", "Collider dimensions out of range", "/spawn/collider");
                }
            } else if (const auto* mesh = std::get_if<schema::NativeGameColliderOption1>(&*entity.collider)) {
                if (mesh->shape != "mesh") {
                    throw Error("validation_error", "Invalid mesh collider shape", "/spawn/collider");
                }
                if (entity.character.has_value() ||
                    (entity.body.has_value() && entity.body->type != schema::NativeGameBodyType::Static)) {
                    throw Error("validation_error", "Triangle mesh requires a static body", "/spawn/collider");
                }
                if (mesh->vertices.size() < 3 || mesh->indices.size() < 3 || mesh->indices.size() % 3 != 0) {
                    throw Error("validation_error", "Mesh indices require triangles", "/spawn/collider");
                }
                for (const std::int64_t value : mesh->indices) {
                    if (value < 0 || static_cast<std::size_t>(value) >= mesh->vertices.size()) {
                        throw Error("validation_error", "Mesh index out of range", "/spawn/collider");
                    }
                }
                for (const auto& vertex : mesh->vertices) {
                    boundedVector(vertex);
                }
            } else if (const auto* compound = std::get_if<schema::NativeGameColliderOption2>(&*entity.collider)) {
                validateCompoundCollider3d(*compound, "/spawn/collider");
            } else {
                throw Error("validation_error", "Invalid collider", "/spawn/collider");
            }
        }
        if (entity.character.has_value() && entity.character->motor.has_value()) {
            validateCharacterMotor3d(*entity.character->motor, "/spawn/character/motor");
        }
    }
    if (entity.playerSpawn.has_value()) {
        validatePlayerSpawn(*entity.playerSpawn, "/spawn/playerSpawn");
    }
    if (entity.replication.has_value()) {
        validateReplication(*entity.replication, "/spawn/replication");
    }
    if (entity.visual.has_value()) {
        if (const auto* model = std::get_if<schema::NativeGameVisualModel>(&*entity.visual)) {
            if (model->cameraRelative.value_or(false) && (physical3d(entity) || entity.parentId.has_value())) {
                throw Error("validation_error", "Camera-relative models must be nonphysical roots", "/spawn/visual/cameraRelative");
            }
        }
    }
}

void validateSpawnEntity2D(const schema::NativeGame2dEntity& entity, const AssetKindMap& assetKinds) {
    const auto& transform = entity.transform;
    if (!std::isfinite(transform.x) || !std::isfinite(transform.y) ||
        !std::isfinite(transform.rotation) || !std::isfinite(transform.scaleX) || !std::isfinite(transform.scaleY)) {
        throw Error("validation_error", "2D transform must be finite", "/spawn/transform");
    }
    if (transform.scaleX == 0.0 || transform.scaleY == 0.0) {
        throw Error("validation_error", "Scale must be nonzero", "/spawn/transform");
    }
    if (std::abs(transform.x) > 1000000.0 || std::abs(transform.y) > 1000000.0) {
        throw Error("validation_error", "Physics coordinate exceeds supported range", "/spawn/transform");
    }
    const bool transformed = transform.rotation != 0.0 || transform.scaleX != 1.0 || transform.scaleY != 1.0;
    const bool spatial = entity.body2d.has_value() || entity.collider2d.has_value() || entity.tilemap.has_value();
    if ((spatial || entity.camera2d.has_value()) && transformed) {
        throw Error("validation_error", "2D physics cannot be rotated or scaled", "/spawn/transform");
    }
    if (entity.body2d.has_value()) {
        if (!std::isfinite(entity.body2d->velocity.x) || !std::isfinite(entity.body2d->velocity.y)) {
            throw Error("validation_error", "2D body velocity must be finite", "/spawn/body2d");
        }
    }
    if (entity.collider2d.has_value()) {
        if (!std::isfinite(entity.collider2d->width) || entity.collider2d->width <= 0.0 ||
            !std::isfinite(entity.collider2d->height) || entity.collider2d->height <= 0.0) {
            throw Error("validation_error", "2D collider dimensions must be positive", "/spawn/collider2d");
        }
    }
    if (entity.sprite.has_value()) {
        if (!std::isfinite(entity.sprite->width) || entity.sprite->width <= 0.0 ||
            !std::isfinite(entity.sprite->height) || entity.sprite->height <= 0.0) {
            throw Error("validation_error", "2D sprite dimensions must be positive", "/spawn/sprite");
        }
        const auto found = assetKinds.find(entity.sprite->assetId);
        if (found == assetKinds.end() || found->second != schema::NativeGameAssetKind::Image) {
            throw Error("validation_error", "2D visual requires an image asset", "/spawn/assets");
        }
    }
    if (entity.tilemap.has_value()) {
        const auto found = assetKinds.find(entity.tilemap->assetId);
        if (found == assetKinds.end() || found->second != schema::NativeGameAssetKind::Image) {
            throw Error("validation_error", "2D visual requires an image asset", "/spawn/assets");
        }
    }
    if (entity.playerSpawn.has_value()) {
        validatePlayerSpawn(*entity.playerSpawn, "/spawn/playerSpawn");
    }
    if (entity.replication.has_value()) {
        validateReplication(*entity.replication, "/spawn/replication");
    }
}

template <typename DocT, typename EntityT, typename RuntimeEntityT, typename ValidateDimensionFn>
std::vector<RuntimeEntity> validateAndExpandSpawnEntityTypedImpl(
    const DocT& doc,
    std::span<const RuntimeEntity> liveEntities,
    const EntityT& rootEntity,
    std::size_t entityBudget,
    ValidateDimensionFn&& validateDimensionSpecific) {
    using PrefabT = typename decltype(doc.prefabs)::value_type;

    if (!isValidGameId(rootEntity.id)) {
        throw Error("validation_error", "Invalid entity id: " + rootEntity.id, "/spawn/id");
    }
    if (rootEntity.name.size() > 256) {
        throw Error("validation_error", "Entity name exceeds limit", "/spawn/name");
    }
    if (rootEntity.parentId.has_value() && !isValidGameId(*rootEntity.parentId)) {
        throw Error("validation_error", "Invalid parent id: " + *rootEntity.parentId, "/spawn/parentId");
    }
    if (rootEntity.prefabId.has_value() && !isValidGameId(*rootEntity.prefabId)) {
        throw Error("validation_error", "Invalid prefab id: " + *rootEntity.prefabId, "/spawn/prefabId");
    }
    if (!rootEntity.prefabOverrides.empty() && !rootEntity.prefabId.has_value()) {
        throw Error("validation_error", "Overrides require a prefab instance", "/spawn/prefabOverrides");
    }

    std::unordered_map<std::string_view, const PrefabT*> prefabIndex;
    prefabIndex.reserve(doc.prefabs.size());
    for (const auto& prefab : doc.prefabs) {
        prefabIndex.emplace(prefab.id, &prefab);
    }

    std::unordered_set<std::string_view> scriptIds;
    scriptIds.reserve(doc.scripts.size());
    for (const auto& script : doc.scripts) {
        scriptIds.insert(script.id);
    }

    AssetKindMap assetKinds;
    assetKinds.reserve(doc.assets.size());
    for (const auto& asset : doc.assets) {
        assetKinds.emplace(asset.id, asset.kind);
    }

    std::unordered_set<std::string_view> liveIndex;
    liveIndex.reserve(liveEntities.size());
    for (const auto& live : liveEntities) {
        liveIndex.insert(runtimeEntityId(live));
    }

    struct PendingItem {
        EntityT entity;
        std::size_t bytes = 0;
        std::vector<std::string_view> prefabChain;
    };

    std::vector<RuntimeEntity> created;
    std::vector<PendingItem> pending;
    std::unordered_set<std::string> createdIds;
    std::size_t bytes = 0;
    std::size_t pendingBytes = 0;

    auto enqueue = [&](EntityT child, std::vector<std::string_view> chain) {
        const std::size_t size = estimateEntityBytes(child);
        if (size > kMaxExpansionBytes - pendingBytes) {
            throw Error("resource_limit", "Prefab expansion work exceeds 16 MiB budget");
        }
        pendingBytes += size;
        pending.push_back(PendingItem{std::move(child), size, std::move(chain)});
    };

    auto validateSingleEntity = [&](const EntityT& entity) {
        if (entity.id.empty()) {
            throw Error("validation_error", "Invalid entity id", "/spawn/id");
        }
        if (entity.name.size() > 256) {
            throw Error("validation_error", "Entity name exceeds limit", "/spawn/name");
        }
        if (entity.parentId.has_value()) {
            const auto& parent = *entity.parentId;
            if (parent == entity.id) {
                throw Error("validation_error", "Entity hierarchy cycle at " + entity.id, "/spawn/parentId");
            }
            if (!liveIndex.contains(parent) && !createdIds.contains(parent)) {
                throw Error("validation_error", "Parent does not exist: " + parent, "/spawn/parentId");
            }
        }
        if (entity.prefabId.has_value() && !prefabIndex.contains(*entity.prefabId)) {
            throw Error("validation_error", "Prefab does not exist", "/spawn/prefabId");
        }
        if (!entity.prefabOverrides.empty() && !entity.prefabId.has_value()) {
            throw Error("validation_error", "Overrides require a prefab instance", "/spawn/prefabOverrides");
        }
        if (entity.behaviors.size() > 128) {
            throw Error("validation_error", "Too many behaviors", "/spawn/behaviors");
        }
        std::unordered_set<std::string_view> behaviorIds;
        behaviorIds.reserve(entity.behaviors.size());
        for (const auto& behavior : entity.behaviors) {
            if (!isValidGameId(behavior.id)) {
                throw Error("validation_error", "Invalid behavior id: " + behavior.id, "/spawn/behaviors");
            }
            if (!behaviorIds.insert(behavior.id).second) {
                throw Error("validation_error", "Duplicate id: " + behavior.id, "/spawn/behaviors");
            }
            if (!scriptIds.contains(behavior.scriptId)) {
                throw Error("validation_error", "Behavior script does not exist", "/spawn/behaviors");
            }
        }
        if (entity.assetIds.size() > 128) {
            throw Error("validation_error", "Too many asset references", "/spawn/assetIds");
        }
        for (const auto& assetId : entity.assetIds) {
            if (!assetKinds.contains(assetId)) {
                throw Error("validation_error", "Asset does not exist", "/spawn/assetIds");
            }
        }
        validateDimensionSpecific(entity, assetKinds);
    };

    enqueue(rootEntity, {});
    while (!pending.empty()) {
        checkCancellation();
        auto item = std::move(pending.back());
        pending.pop_back();
        pendingBytes -= item.bytes;
        auto& current = item.entity;

        if (liveEntities.size() + created.size() >= entityBudget) {
            throw Error("resource_limit", "Expanded scene exceeds entity budget");
        }
        const std::string id = current.id;
        if (liveIndex.contains(id) || !createdIds.insert(id).second) {
            throw Error("validation_error", "Expanded prefab identity collision: " + id);
        }
        validateSingleEntity(current);

        if (current.prefabId.has_value()) {
            const std::string prefabId = *current.prefabId;
            if (std::find(item.prefabChain.begin(), item.prefabChain.end(), std::string_view(prefabId)) != item.prefabChain.end()) {
                throw Error("validation_error", "Prefab dependency cycle at " + prefabId);
            }
            const auto foundPrefab = prefabIndex.find(prefabId);
            if (foundPrefab == prefabIndex.end()) {
                throw Error("validation_error", "Prefab does not exist: " + prefabId);
            }
            const auto& prefab = *foundPrefab->second;
            std::unordered_set<std::string_view> templateIds;
            templateIds.reserve(prefab.entities.size());
            for (const auto& pe : prefab.entities) {
                templateIds.insert(pe.id);
            }
            std::unordered_map<std::string_view, std::size_t> prefabOverrides;
            prefabOverrides.reserve(current.prefabOverrides.size());
            for (std::size_t i = 0; i < current.prefabOverrides.size(); ++i) {
                const auto& target = current.prefabOverrides[i].entityId;
                if (!templateIds.contains(target)) {
                    throw Error("validation_error", "Override target does not exist", "/spawn/prefabOverrides");
                }
                if (!prefabOverrides.emplace(target, i).second) {
                    throw Error("validation_error", "Duplicate override target", "/spawn/prefabOverrides");
                }
            }
            if (prefab.entities.size() > entityBudget - liveEntities.size() - created.size() - pending.size() - 1) {
                throw Error("resource_limit", "Expanded scene exceeds entity budget");
            }
            std::vector<std::string_view> childChain = item.prefabChain;
            childChain.push_back(prefab.id);
            for (auto it = prefab.entities.rbegin(); it != prefab.entities.rend(); ++it) {
                const auto found = prefabOverrides.find(it->id);
                EntityT child = found == prefabOverrides.end()
                    ? *it
                    : applyOverrideTyped(*it, current.prefabOverrides[found->second]);
                child.id = id + ":" + child.id;
                child.omittedFields_.reset(EntityT::kOmitted_id);
                child.parentId = child.parentId.has_value()
                    ? (id + ":" + *child.parentId)
                    : id;
                enqueue(std::move(child), childChain);
            }
            current.prefabId.reset();
            current.prefabOverrides.clear();
            current.omittedFields_.reset(EntityT::kOmitted_prefabOverrides);
        }

        const std::size_t entityBytes = estimateEntityBytes(current);
        if (entityBytes > kMaxExpansionBytes - bytes) {
            throw Error("resource_limit", "Expanded scene exceeds 16 MiB budget");
        }
        bytes += entityBytes;
        RuntimeEntityT runtime;
        runtime.authored = std::move(current);
        created.emplace_back(std::move(runtime));
    }

    return created;
}

// --- Pure C++ Typed Operations & Transaction Helpers ---

template <typename OpT>
void ensureOpKind(OpT& op, std::string_view expected) {
    if (op.kind.empty()) {
        op.kind = std::string(expected);
    } else if (op.kind != expected) {
        throw Error("validation_error", "Operation kind mismatch");
    }
    op.omittedFields_.reset(OpT::kOmitted_kind);
}

void validateTransactionHeader(
    std::string_view requestId,
    std::int64_t expectedRevision,
    std::size_t operationCount) {
    if (!isValidGameId(requestId)) {
        throw Error("validation_error", "Invalid request id", "/requestId");
    }
    if (expectedRevision < 0 || expectedRevision > kMaxSafeInteger) {
        throw Error("validation_error", "Invalid expectedRevision", "/expectedRevision");
    }
    if (operationCount == 0 || operationCount > 1024) {
        throw Error("validation_error", "Transaction operations count out of range", "/operations");
    }
}

void validateOpCommonFields(const schema::NativeGameOperationRemoveScene& op) {
    if (!isValidGameId(op.sceneId)) { throw Error("validation_error", "Invalid sceneId", "/operations"); }
}
void validateOpCommonFields(const schema::NativeGameOperationRemoveEntity& op) {
    if (!isValidGameId(op.sceneId) || !isValidGameId(op.entityId)) {
        throw Error("validation_error", "Invalid entity removal id", "/operations");
    }
}
void validateOpCommonFields(const schema::NativeGameOperationCloneEntity& op) {
    if (!isValidGameId(op.sceneId) || !isValidGameId(op.entityId) || !isValidGameId(op.newId)) {
        throw Error("validation_error", "Invalid cloneEntity id", "/operations");
    }
}
void validateOpCommonFields(const schema::NativeGameOperationRemovePrefab& op) {
    if (!isValidGameId(op.prefabId)) { throw Error("validation_error", "Invalid prefabId", "/operations"); }
}
void validateOpCommonFields(const schema::NativeGameOperationRemoveScript& op) {
    if (!isValidGameId(op.scriptId)) { throw Error("validation_error", "Invalid scriptId", "/operations"); }
}
void validateOpCommonFields(const schema::NativeGameOperationRemoveAsset& op) {
    if (!isValidGameId(op.assetId)) { throw Error("validation_error", "Invalid assetId", "/operations"); }
}
void validateOpCommonFields(const schema::NativeGameOperationSetTitle& op) {
    const std::size_t len = utf16Length(op.title);
    if (len < 1 || len > 256) { throw Error("validation_error", "Invalid title", "/operations"); }
}
void validateOpCommonFields(const schema::NativeGameOperationSetInputActions& op) {
    validateInputActions(op.inputActions);
}

void normalizeOp3d(schema::NativeGameOperation& op) {
    std::visit([](auto& item) {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, schema::NativeGameOperationAddScene>) {
            ensureOpKind(item, "addScene");
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScene>) {
            ensureOpKind(item, "removeScene");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationAddEntity>) {
            ensureOpKind(item, "addEntity");
            if (!isValidGameId(item.sceneId)) { throw Error("validation_error", "Invalid sceneId", "/operations"); }
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationUpdateEntity>) {
            ensureOpKind(item, "updateEntity");
            if (!isValidGameId(item.sceneId)) { throw Error("validation_error", "Invalid sceneId", "/operations"); }
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveEntity>) {
            ensureOpKind(item, "removeEntity");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationCloneEntity>) {
            ensureOpKind(item, "cloneEntity");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationAddPrefab>) {
            ensureOpKind(item, "addPrefab");
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemovePrefab>) {
            ensureOpKind(item, "removePrefab");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetScript>) {
            ensureOpKind(item, "setScript");
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScript>) {
            ensureOpKind(item, "removeScript");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetAsset>) {
            ensureOpKind(item, "setAsset");
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveAsset>) {
            ensureOpKind(item, "removeAsset");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetInputActions>) {
            ensureOpKind(item, "setInputActions");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetTitle>) {
            ensureOpKind(item, "setTitle");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationReplaceDocument>) {
            ensureOpKind(item, "replaceDocument");
        } else {
            throw Error("validation_error", "Unsupported document operation");
        }
    }, op);
}

void normalizeOp2d(schema::NativeGame2dOperation& op) {
    std::visit([](auto& item) {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, schema::NativeGame2dOperationSetAsset>) {
            ensureOpKind(item, "setAsset");
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScene>) {
            ensureOpKind(item, "removeScene");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveEntity>) {
            ensureOpKind(item, "removeEntity");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationCloneEntity>) {
            ensureOpKind(item, "cloneEntity");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemovePrefab>) {
            ensureOpKind(item, "removePrefab");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetScript>) {
            ensureOpKind(item, "setScript");
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScript>) {
            ensureOpKind(item, "removeScript");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveAsset>) {
            ensureOpKind(item, "removeAsset");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetInputActions>) {
            ensureOpKind(item, "setInputActions");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetTitle>) {
            ensureOpKind(item, "setTitle");
            validateOpCommonFields(item);
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationAddScene>) {
            ensureOpKind(item, "addScene");
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationAddEntity>) {
            ensureOpKind(item, "addEntity");
            if (!isValidGameId(item.sceneId)) { throw Error("validation_error", "Invalid sceneId", "/operations"); }
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationUpdateEntity>) {
            ensureOpKind(item, "updateEntity");
            if (!isValidGameId(item.sceneId)) { throw Error("validation_error", "Invalid sceneId", "/operations"); }
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationAddPrefab>) {
            ensureOpKind(item, "addPrefab");
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationReplaceDocument>) {
            ensureOpKind(item, "replaceDocument");
        } else {
            throw Error("validation_error", "Unsupported document operation");
        }
    }, op);
}

template <typename T>
T& findById(std::vector<T>& values, const std::string& id) {
    for (auto& value : values) {
        if (value.id == id) { return value; }
    }
    throw Error("validation_error", "Resource does not exist: " + id);
}

template <typename T>
void eraseById(std::vector<T>& values, const std::string& id) {
    const auto found = std::find_if(values.begin(), values.end(), [&](const T& value) { return value.id == id; });
    if (found == values.end()) {
        throw Error("validation_error", "Resource does not exist: " + id);
    }
    values.erase(found);
}

template <typename T>
void addUniqueById(std::vector<T>& values, const T& value) {
    for (const auto& existing : values) {
        if (existing.id == value.id) {
            throw Error("validation_error", "Resource already exists");
        }
    }
    values.push_back(value);
}

template <typename T>
void setById(std::vector<T>& values, const T& value) {
    for (auto& existing : values) {
        if (existing.id == value.id) {
            existing = value;
            return;
        }
    }
    values.push_back(value);
}

void applyOperation3d(schema::NativeGame3dDocument& candidate, const schema::NativeGameOperation& op) {
    std::visit([&](const auto& item) {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, schema::NativeGameOperationReplaceDocument>) {
            if (item.document.id != candidate.id) {
                throw Error("validation_error", "Cannot replace document identity");
            }
            auto replacement = item.document;
            replacement.revision = candidate.revision;
            replacement.omittedFields_.reset(schema::NativeGame3dDocument::kOmitted_revision);
            candidate = std::move(replacement);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationAddScene>) {
            addUniqueById(candidate.scenes, item.scene);
            candidate.omittedFields_.reset(schema::NativeGame3dDocument::kOmitted_scenes);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScene>) {
            eraseById(candidate.scenes, item.sceneId);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationAddPrefab>) {
            addUniqueById(candidate.prefabs, item.prefab);
            candidate.omittedFields_.reset(schema::NativeGame3dDocument::kOmitted_prefabs);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemovePrefab>) {
            eraseById(candidate.prefabs, item.prefabId);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetScript>) {
            setById(candidate.scripts, item.script);
            candidate.omittedFields_.reset(schema::NativeGame3dDocument::kOmitted_scripts);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScript>) {
            eraseById(candidate.scripts, item.scriptId);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetAsset>) {
            setById(candidate.assets, item.asset);
            candidate.omittedFields_.reset(schema::NativeGame3dDocument::kOmitted_assets);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveAsset>) {
            eraseById(candidate.assets, item.assetId);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetTitle>) {
            candidate.title = item.title;
            candidate.omittedFields_.reset(schema::NativeGame3dDocument::kOmitted_title);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetInputActions>) {
            candidate.inputActions = item.inputActions;
            candidate.omittedFields_.reset(schema::NativeGame3dDocument::kOmitted_inputActions);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationAddEntity>) {
            auto& scene = findById(candidate.scenes, item.sceneId);
            addUniqueById(scene.entities, item.entity);
            scene.omittedFields_.reset(schema::NativeGameScene::kOmitted_entities);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationUpdateEntity>) {
            auto& scene = findById(candidate.scenes, item.sceneId);
            findById(scene.entities, item.entity.id) = item.entity;
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveEntity>) {
            auto& scene = findById(candidate.scenes, item.sceneId);
            eraseById(scene.entities, item.entityId);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationCloneEntity>) {
            auto& scene = findById(candidate.scenes, item.sceneId);
            auto entity = findById(scene.entities, item.entityId);
            entity.id = item.newId;
            entity.omittedFields_.reset(schema::NativeGameEntity::kOmitted_id);
            addUniqueById(scene.entities, entity);
        } else {
            throw Error("validation_error", "Unsupported document operation");
        }
    }, op);
}

void applyOperation2d(schema::NativeGame2dDocument& candidate, const schema::NativeGame2dOperation& op) {
    std::visit([&](const auto& item) {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, schema::NativeGame2dOperationReplaceDocument>) {
            if (item.document.id != candidate.id) {
                throw Error("validation_error", "Cannot replace document identity");
            }
            auto replacement = item.document;
            replacement.revision = candidate.revision;
            replacement.omittedFields_.reset(schema::NativeGame2dDocument::kOmitted_revision);
            candidate = std::move(replacement);
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationAddScene>) {
            addUniqueById(candidate.scenes, item.scene);
            candidate.omittedFields_.reset(schema::NativeGame2dDocument::kOmitted_scenes);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScene>) {
            eraseById(candidate.scenes, item.sceneId);
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationAddPrefab>) {
            addUniqueById(candidate.prefabs, item.prefab);
            candidate.omittedFields_.reset(schema::NativeGame2dDocument::kOmitted_prefabs);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemovePrefab>) {
            eraseById(candidate.prefabs, item.prefabId);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetScript>) {
            setById(candidate.scripts, item.script);
            candidate.omittedFields_.reset(schema::NativeGame2dDocument::kOmitted_scripts);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScript>) {
            eraseById(candidate.scripts, item.scriptId);
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationSetAsset>) {
            setById(candidate.assets, item.asset);
            candidate.omittedFields_.reset(schema::NativeGame2dDocument::kOmitted_assets);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveAsset>) {
            eraseById(candidate.assets, item.assetId);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetTitle>) {
            candidate.title = item.title;
            candidate.omittedFields_.reset(schema::NativeGame2dDocument::kOmitted_title);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetInputActions>) {
            candidate.inputActions = item.inputActions;
            candidate.omittedFields_.reset(schema::NativeGame2dDocument::kOmitted_inputActions);
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationAddEntity>) {
            auto& scene = findById(candidate.scenes, item.sceneId);
            addUniqueById(scene.entities, item.entity);
            scene.omittedFields_.reset(schema::NativeGame2dScene::kOmitted_entities);
        } else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationUpdateEntity>) {
            auto& scene = findById(candidate.scenes, item.sceneId);
            findById(scene.entities, item.entity.id) = item.entity;
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveEntity>) {
            auto& scene = findById(candidate.scenes, item.sceneId);
            eraseById(scene.entities, item.entityId);
        } else if constexpr (std::is_same_v<T, schema::NativeGameOperationCloneEntity>) {
            auto& scene = findById(candidate.scenes, item.sceneId);
            auto entity = findById(scene.entities, item.entityId);
            entity.id = item.newId;
            entity.omittedFields_.reset(schema::NativeGame2dEntity::kOmitted_id);
            addUniqueById(scene.entities, entity);
        } else {
            throw Error("validation_error", "Unsupported document operation");
        }
    }, op);
}

TypedOperations makeReplaceInverse(schema::NativeGameDocument previous) {
    if (auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&previous)) {
        schema::NativeGameOperationReplaceDocument op;
        op.kind = "replaceDocument";
        op.document = std::move(*doc3d);
        return std::vector<schema::NativeGameOperation>{std::move(op)};
    }
    auto& doc2d = std::get<schema::NativeGame2dDocument>(previous);
    schema::NativeGame2dOperationReplaceDocument op;
    op.kind = "replaceDocument";
    op.document = std::move(doc2d);
    return std::vector<schema::NativeGame2dOperation>{std::move(op)};
}

Json encodeTypedOperations(const TypedOperations& operations) {
    Json out = Json::array();
    if (const auto* ops3d = std::get_if<std::vector<schema::NativeGameOperation>>(&operations)) {
        for (const auto& op : *ops3d) {
            out.push_back(schema::toJson_NativeGameOperation(op));
        }
    } else {
        const auto& ops2d = std::get<std::vector<schema::NativeGame2dOperation>>(operations);
        for (const auto& op : ops2d) {
            out.push_back(schema::toJson_NativeGame2dOperation(op));
        }
    }
    return out;
}

std::uint64_t getDocumentRevision(const schema::NativeGameDocument& doc) {
    if (const auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
        return static_cast<std::uint64_t>(doc3d->revision);
    }
    if (const auto* doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
        return static_cast<std::uint64_t>(doc2d->revision);
    }
    throw Error("validation_error", "Unsupported document dimension");
}

void setDocumentRevision(schema::NativeGameDocument& doc, std::uint64_t revision) {
    if (auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
        doc3d->revision = static_cast<std::int64_t>(revision);
        doc3d->omittedFields_.reset(schema::NativeGame3dDocument::kOmitted_revision);
        return;
    }
    if (auto* doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
        doc2d->revision = static_cast<std::int64_t>(revision);
        doc2d->omittedFields_.reset(schema::NativeGame2dDocument::kOmitted_revision);
        return;
    }
    throw Error("validation_error", "Unsupported document dimension");
}

} // namespace

Json validateDocument(Json document) {
    return validateDocumentJsonWithSize(std::move(document)).normalized;
}

schema::NativeGameDocument validateDocumentTyped(const Json& rawDocument) {
    return validateDocumentJsonWithSize(rawDocument).typed;
}

schema::NativeGameDocument validateDocumentTyped(schema::NativeGameDocument document) {
    return validateDocumentTypedWithSize(std::move(document)).document;
}

ComponentAttachResult canAttachComponent(
    const schema::NativeGameDocument& document,
    std::string_view sceneId,
    std::string_view entityId,
    schema::components::AuthoredComponentId componentId) {
    const auto* desc = schema::components::findAuthoredComponentById(componentId);
    if (!desc) {
        return {false, "Unknown component"};
    }
    const auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&document);
    const auto* doc2d = std::get_if<schema::NativeGame2dDocument>(&document);
    if (!doc3d && !doc2d) {
        return {false, "Unsupported document dimension"};
    }
    if (doc3d && hasFlag(desc->flags, ComponentFlags::Dim2D)) {
        return {false, "2D component cannot be attached in a 3D document"};
    }
    if (doc2d && hasFlag(desc->flags, ComponentFlags::Dim3D)) {
        return {false, "3D component cannot be attached in a 2D document"};
    }
    if (hasFlag(desc->flags, ComponentFlags::Required)) {
        return {false, "Required component is always present and cannot be attached"};
    }
    if (componentId == AuthoredComponentId::PrefabInstance) {
        return {false, "PrefabInstance cannot be attached as a component"};
    }
    if (doc3d) {
        return canAttachComponent3d(*doc3d, sceneId, entityId, *desc);
    }
    return canAttachComponent2d(*doc2d, sceneId, entityId, *desc);
}

std::vector<RuntimeEntity> resolvePrefabsTyped(
    const schema::NativeGameDocument& document,
    const std::string& sceneId) {
    if (const auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&document)) {
        return resolvePrefabsTypedImpl<schema::NativeGame3dDocument, RuntimeEntity3D>(
            *doc3d, sceneId, kMax3dEntities);
    }
    if (const auto* doc2d = std::get_if<schema::NativeGame2dDocument>(&document)) {
        return resolvePrefabsTypedImpl<schema::NativeGame2dDocument, RuntimeEntity2D>(
            *doc2d, sceneId, kMax2dEntities);
    }
    throw Error("validation_error", "Unsupported document dimension");
}

Json resolvePrefabs(const Json& document, const std::string& sceneId) {
    const Json* selectedScene = nullptr;
    for (const auto& scene : document.at("scenes")) {
        if (scene.at("id") == sceneId) { selectedScene = &scene; break; }
    }
    if (!selectedScene) { throw Error("validation_error", "Scene does not exist: " + sceneId); }
    const auto& scene = *selectedScene;
    std::unordered_map<std::string, const Json*> prefabIndex;
    for (const auto& prefab : document.at("prefabs")) {
        prefabIndex.emplace(prefab.at("id").get<std::string>(), &prefab);
    }
    Json result = Json::array();
    std::vector<Json> pending;
    std::unordered_set<std::string> ids;
    std::size_t bytes = 0;
    std::size_t pendingBytes = 0;
    const std::size_t entityBudget = document.at("dimension") == "2d" ? kMax2dEntities : kMax3dEntities;
    auto enqueue = [&](Json child) {
        const auto size = child.dump().size();
        if (size > kMaxExpansionBytes - pendingBytes) {
            throw Error("resource_limit", "Prefab expansion work exceeds 16 MiB budget");
        }
        pendingBytes += size;
        pending.push_back(std::move(child));
    };
    for (auto it = scene.at("entities").rbegin(); it != scene.at("entities").rend(); ++it) { enqueue(*it); }
    while (!pending.empty()) {
        checkCancellation();
        auto entity = std::move(pending.back());
        pending.pop_back();
        pendingBytes -= entity.dump().size();
        if (result.size() >= entityBudget) {
            throw Error("resource_limit", "Expanded scene exceeds entity budget");
        }
        const auto id = entity.at("id").get<std::string>();
        if (!ids.insert(id).second) {
            throw Error("validation_error", "Expanded prefab identity collision: " + id);
        }
        if (entity.contains("prefabId")) {
            const auto prefabId = entity.at("prefabId").get<std::string>();
            const auto foundPrefab = prefabIndex.find(prefabId);
            if (foundPrefab == prefabIndex.end()) {
                throw Error("validation_error", "Prefab does not exist: " + prefabId);
            }
            const auto& prefab = *foundPrefab->second;
            Index overrides;
            for (std::size_t i = 0; i < entity.at("prefabOverrides").size(); ++i) {
                overrides.emplace(entity.at("prefabOverrides")[i].at("entityId").get<std::string>(), i);
            }
            if (prefab.at("entities").size() > entityBudget - result.size() - pending.size() - 1) {
                throw Error("resource_limit", "Expanded scene exceeds entity budget");
            }
            for (auto it = prefab.at("entities").rbegin(); it != prefab.at("entities").rend(); ++it) {
                const auto found = overrides.find(it->at("id").get<std::string>());
                auto child = found == overrides.end()
                    ? *it
                    : applyOverrideJson(*it, Json::array({entity.at("prefabOverrides")[found->second]}));
                child["id"] = id + ":" + child.at("id").get<std::string>();
                child["parentId"] = child.contains("parentId")
                    ? id + ":" + child.at("parentId").get<std::string>()
                    : id;
                enqueue(std::move(child));
            }
            entity.erase("prefabId");
            entity["prefabOverrides"] = Json::array();
        }
        const auto entityBytes = entity.dump().size();
        if (entityBytes > kMaxExpansionBytes - bytes) {
            throw Error("resource_limit", "Expanded scene exceeds 16 MiB budget");
        }
        bytes += entityBytes;
        result.push_back(std::move(entity));
    }
    return result;
}

Json validateAndExpandSpawnEntity(const Json& document, const Json& liveEntities, Json entity) {
    const bool is2D = document.at("dimension") == "2d";
    const bool rootDensityWithoutMass = !is2D && rawEntityHasDensityWithoutMass(entity);
    entity = normalizeSchema(entitySubSchema(is2D), std::move(entity));
    const std::string rootId = entity.at("id").get<std::string>();

    std::unordered_set<std::string> physicsMaterialIds;
    if (!is2D && document.contains("physicsMaterials") && document.at("physicsMaterials").is_array()) {
        for (const auto& mat : document.at("physicsMaterials")) {
            if (mat.is_object() && mat.contains("id") && mat.at("id").is_string()) {
                physicsMaterialIds.insert(mat.at("id").get<std::string>());
            }
        }
    }

    std::unordered_map<std::string, const Json*> prefabIndex;
    for (const auto& prefab : document.at("prefabs")) {
        prefabIndex.emplace(prefab.at("id").get<std::string>(), &prefab);
    }
    std::unordered_set<std::string> scriptIds;
    for (const auto& script : document.at("scripts")) {
        scriptIds.insert(script.at("id").get<std::string>());
    }
    std::unordered_map<std::string, std::string> assetKinds;
    for (const auto& asset : document.at("assets")) {
        assetKinds.emplace(asset.at("id").get<std::string>(), asset.at("kind").get<std::string>());
    }
    std::unordered_map<std::string, const Json*> liveIndex;
    liveIndex.reserve(liveEntities.size());
    for (const auto& live : liveEntities) {
        liveIndex.emplace(live.at("id").get<std::string>(), &live);
    }

    auto validateSingleEntity = [&](const Json& e, const std::unordered_set<std::string>& newlyAddedIds) {
        (void)e.at("id").get<std::string>();
        if (e.contains("parentId")) {
            const auto parent = e.at("parentId").get<std::string>();
            if (!liveIndex.contains(parent) && !newlyAddedIds.contains(parent)) {
                throw Error("validation_error", "Parent does not exist: " + parent, "/spawn/parentId");
            }
        }
        if (e.contains("prefabId") && !prefabIndex.contains(e.at("prefabId").get<std::string>())) {
            throw Error("validation_error", "Prefab does not exist", "/spawn/prefabId");
        }
        std::unordered_set<std::string> behaviorIds;
        for (const auto& behavior : e.at("behaviors")) {
            const auto bid = behavior.at("id").get<std::string>();
            if (!behaviorIds.insert(bid).second) {
                throw Error("validation_error", "Duplicate id: " + bid, "/spawn/behaviors");
            }
            if (!scriptIds.contains(behavior.at("scriptId").get<std::string>())) {
                throw Error("validation_error", "Behavior script does not exist", "/spawn/behaviors");
            }
        }
        for (const auto& asset : e.at("assetIds")) {
            if (!assetKinds.contains(asset.get<std::string>())) {
                throw Error("validation_error", "Asset does not exist", "/spawn/assetIds");
            }
        }
        if (e.contains("replication") && e.at("replication").contains("properties")) {
            std::unordered_set<std::string> repKeys;
            for (const auto& prop : e.at("replication").at("properties")) {
                const auto key = prop.at("key").get<std::string>();
                if (!repKeys.insert(key).second) {
                    throw Error("validation_error", "Duplicate replicated property key: " + key, "/spawn/replication/properties");
                }
            }
        }
        const auto& transform = e.at("transform");
        if (!is2D) {
            double norm = 0;
            for (const auto& value : transform.at("rotation")) { norm += value.get<double>() * value.get<double>(); }
            if (std::abs(norm - 1.0) > 0.0001) {
                throw Error("validation_error", "Rotation quaternion must be normalized", "/spawn/transform/rotation");
            }
            for (const auto& value : transform.at("scale")) {
                if (value.get<double>() == 0) {
                    throw Error("validation_error", "Scale must be nonzero", "/spawn/transform/scale");
                }
            }
            if (physicalJson(e)) {
                if (e.contains("body") && e.contains("character")) {
                    throw Error("validation_error", "Character and body cannot own the same transform", "/spawn");
                }
                for (const auto& scale : transform.at("scale")) {
                    if (scale.get<double>() != 1.) {
                        throw Error("validation_error", "Physics scale must be identity", "/spawn/transform/scale");
                    }
                }
                auto boundedVector = [&](const Json& vector) {
                    for (const auto& value : vector) {
                        if (std::abs(value.get<double>()) > 1000000.) {
                            throw Error("validation_error", "Physics coordinate exceeds supported range", "/spawn");
                        }
                    }
                };
                boundedVector(transform.at("position"));
                if (e.contains("body")) {
                    const auto& body = e.at("body");
                    boundedVector(body.at("velocity"));
                    if (body.contains("angularVelocity")) { boundedVector(body.at("angularVelocity")); }
                    if (body.contains("materialId")) {
                        const auto matId = body.at("materialId").get<std::string>();
                        if (!physicsMaterialIds.contains(matId)) {
                            throw Error("validation_error", "Physics material does not exist: " + matId, "/spawn/body/materialId");
                        }
                    }
                    if (body.contains("density") && rootDensityWithoutMass && e.at("id") == rootId) {
                        const bool hasVolume = e.contains("collider") && e.at("collider").is_object() &&
                                               e.at("collider").value("shape", std::string{}) != "mesh";
                        if (!hasVolume) {
                            throw Error("validation_error", "Body density without explicit mass requires a volume collider", "/spawn/body/density");
                        }
                    }
                }
                if (e.contains("collider") && e.at("collider").at("shape") == "compound") {
                    for (const auto& sub : e.at("collider").at("shapes")) {
                        boundedVector(sub.at("position"));
                        double qnorm = 0.0;
                        for (const auto& val : sub.at("rotation")) { qnorm += val.get<double>() * val.get<double>(); }
                        if (std::abs(qnorm - 1.0) > 0.0001) {
                            throw Error("validation_error", "Rotation quaternion must be normalized", "/spawn/collider/shapes/rotation");
                        }
                    }
                }
                if (e.contains("collider") && e.at("collider").at("shape") == "mesh") {
                    const auto& collider = e.at("collider");
                    if (e.contains("character") || (e.contains("body") && e.at("body").at("type") != "static")) {
                        throw Error("validation_error", "Triangle mesh requires a static body", "/spawn/collider");
                    }
                    const auto& vertices = collider.at("vertices");
                    const auto& indices = collider.at("indices");
                    if (indices.size() % 3 != 0) {
                        throw Error("validation_error", "Mesh indices require triangles", "/spawn/collider");
                    }
                    for (const auto& value : indices) {
                        if (value.get<std::size_t>() >= vertices.size()) {
                            throw Error("validation_error", "Mesh index out of range", "/spawn/collider");
                        }
                    }
                    for (const auto& vertex : vertices) { boundedVector(vertex); }
                }
            }
            if (e.contains("visual") && e.at("visual").value("cameraRelative", false)) {
                if (physicalJson(e) || e.contains("parentId")) {
                    throw Error("validation_error", "Camera-relative models must be nonphysical roots", "/spawn/visual/cameraRelative");
                }
            }
        } else {
            if (transform.at("scaleX") == 0 || transform.at("scaleY") == 0) {
                throw Error("validation_error", "Scale must be nonzero", "/spawn/transform");
            }
            for (const auto* axis : {"x", "y"}) {
                if (std::abs(transform.at(axis).get<double>()) > 1000000.) {
                    throw Error("validation_error", "Physics coordinate exceeds supported range", "/spawn/transform");
                }
            }
            const bool transformed = transform.at("rotation") != 0 || transform.at("scaleX") != 1 || transform.at("scaleY") != 1;
            const bool spatial = e.contains("body2d") || e.contains("collider2d") || e.contains("tilemap");
            if ((spatial || e.contains("camera2d")) && transformed) {
                throw Error("validation_error", "2D physics cannot be rotated or scaled", "/spawn/transform");
            }
            for (const auto* field : {"sprite", "tilemap"}) {
                if (e.contains(field)) {
                    const auto assetId = e.at(field).at("assetId").get<std::string>();
                    const auto found = assetKinds.find(assetId);
                    if (found == assetKinds.end() || found->second != "image") {
                        throw Error("validation_error", "2D visual requires an image asset", "/spawn/assets");
                    }
                }
            }
        }
    };

    const auto& overrides = entity.at("prefabOverrides");
    if (!overrides.empty() && !entity.contains("prefabId")) {
        throw Error("validation_error", "Overrides require a prefab instance", "/spawn/prefabOverrides");
    }

    const std::size_t entityBudget = is2D ? kMax2dEntities : kMax3dEntities;
    Json created = Json::array();
    std::vector<Json> pending;
    std::unordered_set<std::string> createdIds;
    std::size_t bytes = 0;
    std::size_t pendingBytes = 0;
    auto enqueue = [&](Json child) {
        const auto size = child.dump().size();
        if (size > kMaxExpansionBytes - pendingBytes) {
            throw Error("resource_limit", "Prefab expansion work exceeds 16 MiB budget");
        }
        pendingBytes += size;
        pending.push_back(std::move(child));
    };
    enqueue(std::move(entity));
    while (!pending.empty()) {
        checkCancellation();
        auto current = std::move(pending.back());
        pending.pop_back();
        pendingBytes -= current.dump().size();
        if (liveEntities.size() + created.size() >= entityBudget) {
            throw Error("resource_limit", "Expanded scene exceeds entity budget");
        }
        const auto id = current.at("id").get<std::string>();
        if (liveIndex.contains(id) || !createdIds.insert(id).second) {
            throw Error("validation_error", "Expanded prefab identity collision: " + id);
        }
        validateSingleEntity(current, createdIds);
        if (current.contains("prefabId")) {
            const auto prefabId = current.at("prefabId").get<std::string>();
            const auto foundPrefab = prefabIndex.find(prefabId);
            if (foundPrefab == prefabIndex.end()) {
                throw Error("validation_error", "Prefab does not exist: " + prefabId);
            }
            const auto& prefab = *foundPrefab->second;
            Index prefabOverrides;
            std::unordered_set<std::string> templateIds;
            for (const auto& pe : prefab.at("entities")) { templateIds.insert(pe.at("id").get<std::string>()); }
            for (std::size_t i = 0; i < current.at("prefabOverrides").size(); ++i) {
                const auto target = current.at("prefabOverrides")[i].at("entityId").get<std::string>();
                if (!templateIds.contains(target)) {
                    throw Error("validation_error", "Override target does not exist", "/spawn/prefabOverrides");
                }
                if (!prefabOverrides.emplace(target, i).second) {
                    throw Error("validation_error", "Duplicate override target", "/spawn/prefabOverrides");
                }
            }
            if (prefab.at("entities").size() > entityBudget - liveEntities.size() - created.size() - pending.size() - 1) {
                throw Error("resource_limit", "Expanded scene exceeds entity budget");
            }
            for (auto it = prefab.at("entities").rbegin(); it != prefab.at("entities").rend(); ++it) {
                const auto found = prefabOverrides.find(it->at("id").get<std::string>());
                auto child = found == prefabOverrides.end()
                    ? *it
                    : applyOverrideJson(*it, Json::array({current.at("prefabOverrides")[found->second]}));
                child["id"] = id + ":" + child.at("id").get<std::string>();
                child["parentId"] = child.contains("parentId")
                    ? id + ":" + child.at("parentId").get<std::string>()
                    : id;
                enqueue(std::move(child));
            }
            current.erase("prefabId");
            current["prefabOverrides"] = Json::array();
        }
        const auto entityBytes = current.dump().size();
        if (entityBytes > kMaxExpansionBytes - bytes) {
            throw Error("resource_limit", "Expanded scene exceeds 16 MiB budget");
        }
        bytes += entityBytes;
        created.push_back(std::move(current));
    }
    return created;
}

std::vector<RuntimeEntity> validateAndExpandSpawnEntityTyped(
    const schema::NativeGameDocument& document,
    std::span<const RuntimeEntity> liveEntities,
    const schema::NativeGameEntity& entity) {
    const auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&document);
    if (!doc3d) {
        throw Error("validation_error", "3D spawn requires a 3D document");
    }
    const Index physicsMaterials = validatePhysicsMaterials3d(doc3d->physicsMaterials);
    return validateAndExpandSpawnEntityTypedImpl<schema::NativeGame3dDocument, schema::NativeGameEntity, RuntimeEntity3D>(
        *doc3d, liveEntities, entity, kMax3dEntities,
        [&](const schema::NativeGameEntity& e, const AssetKindMap& assetKinds) {
            validateSpawnEntity3D(e, assetKinds, physicsMaterials);
        });
}

std::vector<RuntimeEntity> validateAndExpandSpawnEntityTyped(
    const schema::NativeGameDocument& document,
    std::span<const RuntimeEntity> liveEntities,
    const schema::NativeGame2dEntity& entity) {
    const auto* doc2d = std::get_if<schema::NativeGame2dDocument>(&document);
    if (!doc2d) {
        throw Error("validation_error", "2D spawn requires a 2D document");
    }
    return validateAndExpandSpawnEntityTypedImpl<schema::NativeGame2dDocument, schema::NativeGame2dEntity, RuntimeEntity2D>(
        *doc2d, liveEntities, entity, kMax2dEntities, validateSpawnEntity2D);
}

Document::Document(Json document) {
    auto validated = validateDocumentJsonWithSize(std::move(document));
    typed_ = std::move(validated.typed);
    typedApproxBytes_ = validated.serializedBytes;
}

Document::Document(schema::NativeGameDocument document) {
    auto validated = validateDocumentTypedWithSize(std::move(document));
    typed_ = std::move(validated.document);
    typedApproxBytes_ = validated.approxBytes;
}

Json Document::inspect() const {
    return schema::toJson_NativeGameDocument(typed_);
}

void Document::pushPast(HistoryEntry entry) {
    constexpr std::size_t kMaxHistoryEntries = 64;
    constexpr std::size_t kMaxHistoryBytes = std::size_t{8} * 1024 * 1024;
    const std::size_t entryBytes = entry.approxBytes;
    past_.push_back(std::move(entry));
    historyBytes_ += entryBytes;
    while (past_.size() > kMaxHistoryEntries ||
           (historyBytes_ > kMaxHistoryBytes && past_.size() > 1)) {
        historyBytes_ -= past_.front().approxBytes;
        past_.pop_front();
    }
}

void Document::checkRevision(std::uint64_t expected) const {
    if (getDocumentRevision(typed_) != expected) {
        throw Error("conflict", "Document revision changed");
    }
}

Json Document::transact(const Json& transaction) {
    const bool is2D = std::holds_alternative<schema::NativeGame2dDocument>(typed_);
    const auto normalized = normalizeSchema(transactionSchema(is2D ? "2d" : "3d"), transaction);
    TypedTransaction typedTx = is2D
        ? TypedTransaction{schema::fromJson_NativeGame2dTransaction(normalized)}
        : TypedTransaction{schema::fromJson_NativeGameTransaction(normalized)};
    if (auto* tx3d = std::get_if<schema::NativeGameTransaction>(&typedTx)) {
        preserveDensityOmittedMassInTransaction3d(transaction, *tx3d);
    }
    const auto result = transactTyped(typedTx);
    return Json{
        {"document", schema::toJson_NativeGameDocument(result.document)},
        {"revision", result.revision},
        {"operations", encodeTypedOperations(result.operations)},
        {"inverseOperations", encodeTypedOperations(result.inverseOperations)},
    };
}

Json Document::undo(std::uint64_t expectedRevision) {
    const auto result = undoTyped(expectedRevision);
    return Json{
        {"document", schema::toJson_NativeGameDocument(result.document)},
        {"revision", result.revision},
        {"operations", encodeTypedOperations(result.operations)},
        {"inverseOperations", encodeTypedOperations(result.inverseOperations)},
    };
}

Json Document::redo(std::uint64_t expectedRevision) {
    const auto result = redoTyped(expectedRevision);
    return Json{
        {"document", schema::toJson_NativeGameDocument(result.document)},
        {"revision", result.revision},
        {"operations", encodeTypedOperations(result.operations)},
        {"inverseOperations", encodeTypedOperations(result.inverseOperations)},
    };
}

DocumentTransactionResult Document::transactTyped(const TypedTransaction& transaction) {
    checkCancellation();
    const bool is2D = std::holds_alternative<schema::NativeGame2dDocument>(typed_);
    TypedOperations appliedOps;
    schema::NativeGameDocument candidate;

    if (const auto* tx3d = std::get_if<schema::NativeGameTransaction>(&transaction)) {
        if (is2D) { throw Error("validation_error", "2D document requires a 2D transaction"); }
        validateTransactionHeader(tx3d->requestId, tx3d->expectedRevision, tx3d->operations.size());
        auto normalizedOps = tx3d->operations;
        for (auto& op : normalizedOps) {
            checkCancellation();
            normalizeOp3d(op);
        }
        checkRevision(static_cast<std::uint64_t>(tx3d->expectedRevision));
        auto candidateDoc = std::get<schema::NativeGame3dDocument>(typed_);
        for (const auto& op : normalizedOps) {
            checkCancellation();
            applyOperation3d(candidateDoc, op);
        }
        candidate = std::move(candidateDoc);
        appliedOps = std::move(normalizedOps);
    } else {
        const auto& tx2d = std::get<schema::NativeGame2dTransaction>(transaction);
        if (!is2D) { throw Error("validation_error", "3D document requires a 3D transaction"); }
        validateTransactionHeader(tx2d.requestId, tx2d.expectedRevision, tx2d.operations.size());
        auto normalizedOps = tx2d.operations;
        for (auto& op : normalizedOps) {
            checkCancellation();
            normalizeOp2d(op);
        }
        checkRevision(static_cast<std::uint64_t>(tx2d.expectedRevision));
        auto candidateDoc = std::get<schema::NativeGame2dDocument>(typed_);
        for (const auto& op : normalizedOps) {
            checkCancellation();
            applyOperation2d(candidateDoc, op);
        }
        candidate = std::move(candidateDoc);
        appliedOps = std::move(normalizedOps);
    }

    auto validated = validateDocumentTypedWithSize(std::move(candidate));
    const auto revision = getDocumentRevision(typed_);
    if (revision >= static_cast<std::uint64_t>(kMaxSafeInteger)) {
        throw Error("resource_limit", "Revision exhausted");
    }
    checkCancellation();
    setDocumentRevision(validated.document, revision + 1);
    auto inverseOps = makeReplaceInverse(typed_);
    auto resultDoc = validated.document;
    HistoryEntry pastEntry{typed_, typedApproxBytes_};

    pushPast(std::move(pastEntry));
    future_.clear();
    typed_ = std::move(validated.document);
    typedApproxBytes_ = validated.approxBytes;
    return DocumentTransactionResult{
        .document = std::move(resultDoc),
        .revision = revision + 1,
        .operations = std::move(appliedOps),
        .inverseOperations = std::move(inverseOps),
    };
}

DocumentTransactionResult Document::undoTyped(std::uint64_t expectedRevision) {
    checkRevision(expectedRevision);
    if (past_.empty()) { throw Error("validation_error", "Nothing to undo"); }
    const auto revision = getDocumentRevision(typed_);
    if (revision >= static_cast<std::uint64_t>(kMaxSafeInteger)) {
        throw Error("resource_limit", "Revision exhausted");
    }
    checkCancellation();

    HistoryEntry restored = past_.back();
    auto appliedOps = makeReplaceInverse(restored.typed);
    setDocumentRevision(restored.typed, revision + 1);
    auto inverseOps = makeReplaceInverse(typed_);
    auto resultDoc = restored.typed;
    HistoryEntry futureEntry{typed_, typedApproxBytes_};

    future_.push_back(std::move(futureEntry));
    historyBytes_ -= past_.back().approxBytes;
    past_.pop_back();
    typed_ = std::move(restored.typed);
    typedApproxBytes_ = restored.approxBytes;
    return DocumentTransactionResult{
        .document = std::move(resultDoc),
        .revision = revision + 1,
        .operations = std::move(appliedOps),
        .inverseOperations = std::move(inverseOps),
    };
}

DocumentTransactionResult Document::redoTyped(std::uint64_t expectedRevision) {
    checkRevision(expectedRevision);
    if (future_.empty()) { throw Error("validation_error", "Nothing to redo"); }
    const auto revision = getDocumentRevision(typed_);
    if (revision >= static_cast<std::uint64_t>(kMaxSafeInteger)) {
        throw Error("resource_limit", "Revision exhausted");
    }
    checkCancellation();

    HistoryEntry restored = future_.back();
    auto appliedOps = makeReplaceInverse(restored.typed);
    setDocumentRevision(restored.typed, revision + 1);
    auto inverseOps = makeReplaceInverse(typed_);
    auto resultDoc = restored.typed;
    HistoryEntry pastEntry{typed_, typedApproxBytes_};

    pushPast(std::move(pastEntry));
    future_.pop_back();
    typed_ = std::move(restored.typed);
    typedApproxBytes_ = restored.approxBytes;
    return DocumentTransactionResult{
        .document = std::move(resultDoc),
        .revision = revision + 1,
        .operations = std::move(appliedOps),
        .inverseOperations = std::move(inverseOps),
    };
}

schema::NativeGameDocument parseDocumentText(std::string_view text) {
    return validateDocumentTyped(Json::parse(text));
}

std::string documentText(const schema::NativeGameDocument& document, int indent) {
    return schema::toJson(document).dump(indent);
}

std::string documentSaveText(const schema::NativeGameDocument& document, std::int64_t revision) {
    Json candidate = schema::toJson(document);
    (void)validateDocumentTyped(candidate);
    candidate["revision"] = revision;
    return Json{{"document", std::move(candidate)}}.dump();
}

std::string describeDocumentError(const std::exception& error) {
    std::string message = error.what();
    if (const auto* detailed = dynamic_cast<const Error*>(&error); detailed && detailed->hasDetails()) {
        message += "\n" + Json::parse(detailed->details.raw).dump(2);
    }
    return message;
}

} // namespace nodetool::game
