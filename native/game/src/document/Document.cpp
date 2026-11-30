#include "Document.h"
#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
#include "core/VisualHierarchy3D.h"
#include "physics/World2D.h"
#include <algorithm>
#include <cmath>
#include <filesystem>
#include <map>
#include <set>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
namespace nodetool::game {
namespace {
using Index = std::unordered_map<std::string, std::size_t>;
Index index(const Json& values, const std::string& path) {
    Index result;
    for (std::size_t i = 0; i < values.size(); ++i) {
        const auto id = values[i].at("id").get<std::string>();
        if (!result.emplace(id, i).second) { throw Error("validation_error", "Duplicate id: " + id, path + "/" + std::to_string(i) + "/id"); }
    }
    return result;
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
            auto [id, leaving] = pending.back(); pending.pop_back();
            if (leaving) { color[id] = 2; continue; }
            if (color[id] == 1) { throw Error("validation_error", label + " cycle at " + id); }
            if (color[id] == 2) { continue; }
            color[id] = 1; pending.emplace_back(id, true);
            const auto found = edges.find(id);
            if (found != edges.end()) {
                for (const auto& next : found->second) { pending.emplace_back(next, false); }
            }
        }
    }
}
bool physical(const Json& entity) {
    return entity.contains("body") || entity.contains("collider") || entity.contains("character");
}
bool identityTransform(const Json& transform) {
    if (transform.contains("x")) {
        return transform.at("x") == 0 && transform.at("y") == 0 && transform.at("rotation") == 0 &&
            transform.at("scaleX") == 1 && transform.at("scaleY") == 1;
    }
    for (const auto& value : transform.at("position")) { if (value.get<double>() != 0.) { return false; } }
    for (const auto& value : transform.at("scale")) { if (value.get<double>() != 1.) { return false; } }
    const auto& rotation = transform.at("rotation");
    return rotation[0].get<double>() == 0. && rotation[1].get<double>() == 0. &&
        rotation[2].get<double>() == 0. && std::abs(rotation[3].get<double>()) == 1.;
}
void validatePhysics(const Json& entities, const Index& ids, const std::string& path) {
    // Each ancestry link is visited once, including large chains of visual anchors.
    std::unordered_map<std::string, bool> blocked, moving;
    for (const auto& start : entities) {
        checkCancellation();
        std::vector<std::string> chain;
        std::string cursor = start.at("id").get<std::string>();
        bool ancestorBlocked = false, ancestorMoving = false;
        while (!blocked.contains(cursor)) {
            const auto& entity = entities[ids.at(cursor)];
            chain.push_back(cursor);
            if (!entity.contains("parentId")) { break; }
            cursor = entity.at("parentId").get<std::string>();
        }
        if (blocked.contains(cursor)) { ancestorBlocked = blocked.at(cursor); ancestorMoving = moving.at(cursor); }
        for (auto it = chain.rbegin(); it != chain.rend(); ++it) {
            const auto& entity = entities[ids.at(*it)];
            if (entity.at("transform").contains("x")) {
                const auto& transform = entity.at("transform");
                const bool transformed = transform.at("rotation") != 0 || transform.at("scaleX") != 1 || transform.at("scaleY") != 1;
                const bool spatial = entity.contains("body2d") || entity.contains("collider2d") || entity.contains("tilemap");
                if (spatial && ancestorMoving) { throw Error("validation_error", "2D physics ancestors must be fixed", path); }
                if (spatial && (ancestorBlocked || transformed)) { throw Error("validation_error", "2D physics cannot be rotated or scaled", path); }
                if ((entity.contains("collider2d") || entity.contains("tilemap") || entity.contains("camera2d")) && (ancestorBlocked || transformed)) {
                    throw Error("validation_error", "2D collider, tilemap or camera cannot be rotated or scaled", path);
                }
                ancestorBlocked = ancestorBlocked || transformed;
                const auto body = entity.value("body2d", Json::object());
                const auto velocity = body.value("velocity", Json{{"x", 0}, {"y", 0}});
                ancestorMoving = ancestorMoving || body.value("type", std::string{}) == "kinematic" || velocity.at("x") != 0 || velocity.at("y") != 0;
                blocked.emplace(*it, ancestorBlocked);
                moving.emplace(*it, ancestorMoving);
                continue;
            }
            if (physical(entity)) {
                if (ancestorBlocked) { throw Error("validation_error", "Physics entity has a transformed or physical ancestor", path); }
                if (entity.contains("body") && entity.contains("character")) { throw Error("validation_error", "Character and body cannot own the same transform", path); }
                for (const auto& scale : entity.at("transform").at("scale")) {
                    if (scale.get<double>() != 1.) { throw Error("validation_error", "Physics scale must be identity", path); }
                }
                auto boundedVector = [&](const Json& vector) {
                    for (const auto& value : vector) {
                        if (std::abs(value.get<double>()) > 1000000.) { throw Error("validation_error", "Physics coordinate exceeds supported range", path); }
                    }
                };
                boundedVector(entity.at("transform").at("position"));
                if (entity.contains("body")) { boundedVector(entity.at("body").at("velocity")); }
                if (entity.contains("collider") && entity.at("collider").at("shape") == "mesh") {
                    const auto& collider = entity.at("collider");
                    if (entity.contains("character") || (entity.contains("body") && entity.at("body").at("type") != "static")) {
                        throw Error("validation_error", "Triangle mesh requires a static body", path);
                    }
                    const auto& vertices = collider.at("vertices");
                    const auto& indices = collider.at("indices");
                    if (indices.size() % 3 != 0) { throw Error("validation_error", "Mesh indices require triangles", path); }
                    for (const auto& value : indices) { if (value.get<std::size_t>() >= vertices.size()) { throw Error("validation_error", "Mesh index out of range", path); } }
                    for (const auto& vertex : vertices) { boundedVector(vertex); }
                }
            }
            ancestorBlocked = ancestorBlocked || physical(entity) || !identityTransform(entity.at("transform")) || (entity.contains("visual") && entity.at("visual").value("cameraRelative", false));
            blocked.emplace(*it, ancestorBlocked);
            moving.emplace(*it, false);
        }
    }
}
void validateEntities(const Json& entities, const Index& prefabs, const Index& scripts, const Index& assets, const std::string& path) {
    const auto ids = index(entities, path);
    std::unordered_map<std::string, std::vector<std::string>> parents;
    for (std::size_t i = 0; i < entities.size(); ++i) {
        checkCancellation();
        const auto& entity = entities[i];
        const auto id = entity.at("id").get<std::string>();
        const auto entityPath = path + "/" + std::to_string(i);
        if (entity.contains("parentId")) {
            const auto parent = entity.at("parentId").get<std::string>();
            if (!ids.contains(parent)) { throw Error("validation_error", "Parent does not exist: " + parent, entityPath + "/parentId"); }
            parents[id].push_back(parent);
        }
        if (entity.contains("prefabId") && !prefabs.contains(entity.at("prefabId").get<std::string>())) { throw Error("validation_error", "Prefab does not exist", entityPath + "/prefabId"); }
        index(entity.at("behaviors"), entityPath + "/behaviors");
        for (const auto& behavior : entity.at("behaviors")) {
            if (!scripts.contains(behavior.at("scriptId").get<std::string>())) { throw Error("validation_error", "Behavior script does not exist", entityPath + "/behaviors"); }
        }
        for (const auto& asset : entity.at("assetIds")) {
            if (!assets.contains(asset.get<std::string>())) { throw Error("validation_error", "Asset does not exist", entityPath + "/assetIds"); }
        }
        if (!entity.at("transform").contains("x")) {
        double norm = 0;
        for (const auto& value : entity.at("transform").at("rotation")) { norm += value.get<double>() * value.get<double>(); }
        if (std::abs(norm - 1.0) > 0.0001) { throw Error("validation_error", "Rotation quaternion must be normalized", entityPath + "/transform/rotation"); }
        for (const auto& value : entity.at("transform").at("scale")) {
            if (value.get<double>() == 0) { throw Error("validation_error", "Scale must be nonzero", entityPath + "/transform/scale"); }
        }
        } else {
            const auto& transform = entity.at("transform");
            if (transform.at("scaleX") == 0 || transform.at("scaleY") == 0) { throw Error("validation_error", "Scale must be nonzero", entityPath + "/transform"); }
            for (const auto* axis : {"x", "y"}) {
                if (std::abs(transform.at(axis).get<double>()) > 1000000.) { throw Error("validation_error", "Physics coordinate exceeds supported range", entityPath + "/transform"); }
            }
        }
    }
    acyclic(parents, "Entity hierarchy");
    validatePhysics(entities, ids, path);
}
Json applyOverride(Json entity, const Json& overrides) {
    for (const auto& override : overrides) {
        if (override.at("entityId") != entity.at("id")) { continue; }
        for (auto field = override.begin(); field != override.end(); ++field) {
            if (field.key() == "entityId") { continue; }
            if (field.key() == "props") {
                for (auto property = field.value().begin(); property != field.value().end(); ++property) { entity["props"][property.key()] = property.value(); }
            } else { entity[field.key()] = field.value(); }
        }
    }
    return entity;
}
Json& find(Json& values, const std::string& id) {
    for (auto& value : values) { if (value.at("id") == id) { return value; } }
    throw Error("validation_error", "Resource does not exist: " + id);
}
void erase(Json& values, const std::string& id) {
    const auto found = std::find_if(values.begin(), values.end(), [&](const auto& value) { return value.at("id") == id; });
    if (found == values.end()) { throw Error("validation_error", "Resource does not exist: " + id); }
    values.erase(found);
}
void add(Json& values, const Json& value) {
    for (const auto& existing : values) { if (existing.at("id") == value.at("id")) { throw Error("validation_error", "Resource already exists"); } }
    values.push_back(value);
}
void set(Json& values, const Json& value) {
    for (auto& existing : values) { if (existing.at("id") == value.at("id")) { existing = value; return; } }
    values.push_back(value);
}
void operation(Json& candidate, const Json& op) {
    const auto kind = op.at("kind").get<std::string>();
    if (kind == "replaceDocument") {
        auto replacement = op.at("document");
        if (replacement.at("id") != candidate.at("id")) { throw Error("validation_error", "Cannot replace document identity"); }
        replacement["revision"] = candidate.at("revision"); candidate = std::move(replacement);
    } else if (kind == "addScene") { add(candidate["scenes"], op.at("scene")); }
    else if (kind == "removeScene") { erase(candidate["scenes"], op.at("sceneId")); }
    else if (kind == "addPrefab") { add(candidate["prefabs"], op.at("prefab")); }
    else if (kind == "removePrefab") { erase(candidate["prefabs"], op.at("prefabId")); }
    else if (kind == "setScript") { set(candidate["scripts"], op.at("script")); }
    else if (kind == "removeScript") { erase(candidate["scripts"], op.at("scriptId")); }
    else if (kind == "setAsset") { set(candidate["assets"], op.at("asset")); }
    else if (kind == "removeAsset") { erase(candidate["assets"], op.at("assetId")); }
    else if (kind == "setTitle") { candidate["title"] = op.at("title"); }
    else if (kind == "setInputActions") { candidate["inputActions"] = op.at("inputActions"); }
    else {
        auto& entities = find(candidate["scenes"], op.at("sceneId"))["entities"];
        if (kind == "addEntity") { add(entities, op.at("entity")); }
        else if (kind == "updateEntity") { find(entities, op.at("entity").at("id")) = op.at("entity"); }
        else if (kind == "removeEntity") { erase(entities, op.at("entityId")); }
        else if (kind == "cloneEntity") {
            auto entity = find(entities, op.at("entityId")); entity["id"] = op.at("newId"); add(entities, entity);
        } else { throw Error("validation_error", "Unsupported document operation"); }
    }
}
}
Json validateDocument(Json document) {
    document = normalizeSchema(documentSchema(), std::move(document));
    if (document.dump().size() > 4 * 1024 * 1024) { throw Error("resource_limit", "Normalized document exceeds 4 MiB budget"); }
    const auto scenes = index(document.at("scenes"), "/scenes");
    const auto prefabs = index(document.at("prefabs"), "/prefabs");
    const auto scripts = index(document.at("scripts"), "/scripts");
    const auto assets = index(document.at("assets"), "/assets");
    index(document.at("inputActions"), "/inputActions");
    if (!scenes.contains(document.at("initialSceneId").get<std::string>())) { throw Error("validation_error", "Initial scene does not exist", "/initialSceneId"); }
    for (const auto& asset : document.at("assets")) {
        const auto path = asset.at("path").get<std::string>();
        if (path.empty() || path.front() == '/' || path.find('\\') != std::string::npos || path.find(':') != std::string::npos) { throw Error("validation_error", "Asset path must be workspace-relative", "/assets"); }
        for (const auto& part : std::filesystem::path(path)) {
            if (part == ".." || part == ".") { throw Error("validation_error", "Asset path contains traversal", "/assets"); }
        }
    }
    std::unordered_map<std::string, std::vector<std::string>> dependencies;
    for (std::size_t i = 0; i < document.at("prefabs").size(); ++i) {
        const auto& prefab = document.at("prefabs")[i];
        validateEntities(prefab.at("entities"), prefabs, scripts, assets, "/prefabs/" + std::to_string(i) + "/entities");
        auto& edges = dependencies[prefab.at("id").get<std::string>()];
        for (const auto& entity : prefab.at("entities")) { if (entity.contains("prefabId")) { edges.push_back(entity.at("prefabId").get<std::string>()); } }
    }
    acyclic(dependencies, "Prefab dependency");
    std::unordered_map<std::string, Index> prefabEntityIndexes;
    for (const auto& prefab : document.at("prefabs")) { prefabEntityIndexes.emplace(prefab.at("id").get<std::string>(), index(prefab.at("entities"), "/prefabs")); }
    auto validateOverrides = [&](const Json& entities, const std::string& path) {
        for (const auto& entity : entities) {
            const auto& overrides = entity.at("prefabOverrides");
            if (overrides.empty()) { continue; }
            if (!entity.contains("prefabId")) { throw Error("validation_error", "Overrides require a prefab instance", path); }
            const auto& templateEntities = document.at("prefabs")[prefabs.at(entity.at("prefabId").get<std::string>())].at("entities");
            const auto& templateIds = prefabEntityIndexes.at(entity.at("prefabId").get<std::string>());
            std::unordered_set<std::string> targets;
            for (const auto& override : overrides) {
                const auto target = override.at("entityId").get<std::string>();
                if (!templateIds.contains(target)) { throw Error("validation_error", "Override target does not exist", path); }
                if (!targets.insert(target).second) { throw Error("validation_error", "Duplicate override target", path); }
                auto candidate = applyOverride(templateEntities[templateIds.at(target)], Json::array({override}));
                // Reference and transform validation is shared with ordinary entities.
                // Parent topology belongs to the intact template, not this field-only candidate.
                candidate.erase("parentId"); candidate["prefabOverrides"] = Json::array();
                validateEntities(Json::array({candidate}), prefabs, scripts, assets, path);
            }
        }
    };
    for (const auto& prefab : document.at("prefabs")) { validateOverrides(prefab.at("entities"), "/prefabs"); }
    for (const auto& scene : document.at("scenes")) { validateOverrides(scene.at("entities"), "/scenes"); }

    for (std::size_t i = 0; i < document.at("scenes").size(); ++i) { validateEntities(document.at("scenes")[i].at("entities"), prefabs, scripts, assets, "/scenes/" + std::to_string(i) + "/entities"); }
    if (document.at("dimension") == "2d") {
        const auto requireImage = [&](const Json& resource) {
            const auto id = resource.at("assetId").get<std::string>();
            if (!assets.contains(id) || document.at("assets")[assets.at(id)].at("kind") != "image") { throw Error("validation_error", "2D visual requires an image asset", "/assets"); }
        };
        for (const auto& background : document.at("backgrounds")) { requireImage(background); }
        for (const auto& scene : document.at("scenes")) {
            for (const auto& background : scene.value("backgrounds", Json::array())) { requireImage(background); }
        }
        for (const auto* collection : {"scenes", "prefabs"}) {
            for (const auto& group : document.at(collection)) {
                for (const auto& entity : group.at("entities")) {
                    for (const auto* component : {"sprite", "tilemap"}) { if (entity.contains(component)) { requireImage(entity.at(component)); } }
                }
            }
        }
    }
    if (document.contains("ui")) {
        if (!document.contains("presentation")) { throw Error("validation_error", "Widget UI requires presentation dimensions", "/presentation"); }
        std::map<std::string, std::string> preceding;
        for (const auto &node : document.at("ui").at("nodes")) {
            const auto id = node.at("id").get<std::string>();
            if (preceding.contains(id)) { throw Error("validation_error", "Duplicate UI node", "/ui/nodes"); }
            if (node.contains("parent")) {
                const auto parent = node.at("parent").get<std::string>();
                if (!preceding.contains(parent) || preceding.at(parent) != "panel") { throw Error("validation_error", "UI parent must be a preceding panel", "/ui/nodes/parent"); }
            }
            if (node.at("kind") != "text" && (!node.contains("width") || !node.contains("height"))) { throw Error("validation_error", "UI panels and bars require dimensions", "/ui/nodes"); }
            if (node.contains("fontId")) {
                const auto font = node.at("fontId").get<std::string>();
                if (!assets.contains(font) || document.at("assets")[assets.at(font)].at("kind") != "font") { throw Error("validation_error", "UI font requires a font asset", "/ui/nodes/fontId"); }
            }
            preceding.emplace(id, node.at("kind").get<std::string>());
        }
    }
    const auto healthTarget = document.value("healthEntityId", std::string{});
    bool healthTargetFound = healthTarget.empty();
    const auto camera = document.value("camera", Json::object());
    if (!camera.empty()) {
        if (camera.value("near", .05) >= camera.value("far", 10000.)) { throw Error("validation_error", "Camera far plane must exceed near plane", "/camera"); }
        if (camera.value("kind", std::string{}) == "firstPerson" &&
            (camera.at("minPitch") > camera.at("pitch") || camera.at("pitch") > camera.at("maxPitch"))) { throw Error("validation_error", "Invalid first-person camera pitch bounds", "/camera"); }
    }
    // Admission and every transaction must prove the scene is usable before commit.
    for (const auto& scene : document.at("scenes")) {
        const auto expanded = resolvePrefabs(document, scene.at("id").get<std::string>());
        validatePhysics(expanded, index(expanded, "/scenes/expanded"), "/scenes/expanded");
        if (document.at("dimension") == "3d") {
            const auto ids = index(expanded, "/scenes/expanded");
            std::vector<std::vector<std::size_t>> children(expanded.size());
            std::vector<bool> receiverHasModel(expanded.size(), false), visited(expanded.size(), false);
            for (std::size_t i = 0; i < expanded.size(); ++i) { if (expanded[i].contains("parentId")) { children[ids.at(expanded[i].at("parentId").get<std::string>())].push_back(i); } }
            for (std::size_t start = 0; start < expanded.size(); ++start) {
                std::vector<std::pair<std::size_t, bool>> pending{{start, false}};
                while (!pending.empty()) {
                    const auto [current, leaving] = pending.back(); pending.pop_back();
                    if (leaving) {
                        const auto &entity = expanded[current];
                        receiverHasModel[current] = entity.contains("visual") && entity.at("visual").at("kind") == "model";
                        for (const auto child : children[current]) { receiverHasModel[current] = receiverHasModel[current] || receiverHasModel[child]; }
                    } else if (!visited[current]) {
                        visited[current] = true; pending.emplace_back(current, true);
                        for (const auto child : children[current]) { pending.emplace_back(child, false); }
                    }
                }
            }
            std::size_t lights = 0, localShadows = 0, directionalShadows = 0, decals = 0, emitters = 0;
            for (const auto &entity : expanded) {
                const auto visual = entity.value("visual", Json::object());
                if ((entity.contains("light3d") || entity.contains("particles") || entity.contains("decal3d") || entity.contains("animator3d") || visual.contains("material") || visual.contains("castShadow") || visual.contains("receiveShadow")) && !scene.contains("environment")) { throw Error("validation_error", "Authored 3D presentation requires an explicit environment", "/scenes/environment"); }
                if (visual.value("kind", std::string{}) == "model") {
                    const auto asset = visual.at("assetId").get<std::string>();
                    if (!assets.contains(asset) || document.at("assets")[assets.at(asset)].at("kind") != "model") { throw Error("validation_error", "Model visual requires a model asset", "/scenes/expanded/visual/assetId"); }
                }
                if (entity.contains("light3d")) {
                    ++lights;
                    if (entity.at("light3d").at("kind") == "directional" && entity.at("light3d").value("castShadow", false)) { ++directionalShadows; }
                    if (entity.at("light3d").at("kind") == "point" && entity.at("light3d").value("castShadow", false)) { ++localShadows; }
                    if (!scene.contains("environment")) { throw Error("validation_error", "Authored 3D lights require an environment", "/scenes/environment"); }
                }
                if (entity.contains("particles")) { emitters += entity.at("particles").at("emitters").size(); index(entity.at("particles").at("emitters"), "/scenes/expanded/particles/emitters"); }
                if (entity.contains("decal3d")) {
                    ++decals;
                    const auto receiver = entity.at("decal3d").at("receiverId").get<std::string>();
                    if (!ids.contains(receiver) || !receiverHasModel[ids.at(receiver)]) { throw Error("validation_error", "Decal receiver must contain a model in this scene", "/scenes/expanded/decal3d/receiverId"); }
                    const auto image = entity.at("decal3d").at("assetId").get<std::string>();
                    if (!assets.contains(image) || document.at("assets")[assets.at(image)].at("kind") != "image") { throw Error("validation_error", "Decal requires an image asset", "/scenes/expanded/decal3d/assetId"); }
                }
                if (entity.contains("animator3d")) {
                    const auto &animator = entity.at("animator3d");
                    if (!entity.contains("visual") || entity.at("visual").at("kind") != "model" || animator.at("clips").size() > 64 || !animator.at("clips").contains(animator.at("initialClip").get<std::string>())) { throw Error("validation_error", "Model animator requires a valid initial clip", "/scenes/expanded/animator3d"); }
                }
            }
            if (lights > 32 || localShadows > 4 || directionalShadows > 1 || decals > 32 || emitters > 1024) { throw Error("resource_limit", "3D scene presentation budget exceeded", "/scenes/expanded"); }
            if (scene.contains("activeCameraId")) {
                const auto selected = scene.at("activeCameraId").get<std::string>();
                if (!ids.contains(selected) || !expanded[ids.at(selected)].contains("camera3d")) { throw Error("validation_error", "Active camera must name a camera3d entity", "/scenes/activeCameraId"); }
                const auto &projection = expanded[ids.at(selected)].at("camera3d").at("projection");
                if (projection.at("near").get<double>() >= projection.at("far").get<double>()) { throw Error("validation_error", "Camera far plane must exceed near plane", "/scenes/activeCameraId"); }
                const Json *cursor = &expanded[ids.at(selected)];
                while (true) {
                    if (cursor->contains("visual") && cursor->at("visual").value("cameraRelative", false)) { throw Error("validation_error", "Active camera cannot depend on a camera-relative branch", "/scenes/activeCameraId"); }
                    if (!cursor->contains("parentId")) { break; }
                    cursor = &expanded[ids.at(cursor->at("parentId").get<std::string>())];
                }
            }
            schema::NativeGameFixedCamera fallbackCamera;
            fallbackCamera.position = {0.0, 0.0, 0.0};
            fallbackCamera.target = {0.0, 0.0, -1.0};
            fallbackCamera.up = Vec3{0.0, 1.0, 0.0};
            fallbackCamera.fov = 60.0;
            if (expanded.size() > 100000) {
                throw Error("resource_limit", "Visual hierarchy entity budget exceeded");
            }
            std::vector<RuntimeEntity3D> typedExpanded;
            typedExpanded.reserve(expanded.size());
            for (const auto &entity : expanded) {
                checkCancellation();
                typedExpanded.push_back(boundary::runtimeEntity3DFromJson(entity));
            }
            resolveVisualHierarchy3DTyped(typedExpanded, fallbackCamera, scene.value("activeCameraId", std::string{}));
            if (scene.contains("environment") && scene.at("environment").contains("sky") && scene.at("environment").at("sky").contains("sunEntityId")) {
                const auto sun = scene.at("environment").at("sky").at("sunEntityId").get<std::string>();
                if (!ids.contains(sun) || !expanded[ids.at(sun)].contains("light3d") || expanded[ids.at(sun)].at("light3d").at("kind") != "directional") { throw Error("validation_error", "Procedural sky sun must name a directional light", "/scenes/environment/sky/sunEntityId"); }
            }
        }
        bool cameraTargetFound = camera.value("kind", std::string{}) != "firstPerson";
        for (const auto &entity : expanded) {
            if (!cameraTargetFound && entity.at("id") == camera.at("targetId")) { cameraTargetFound = true; }
            if (entity.contains("visual") && entity.at("visual").value("cameraRelative", false)) {
                if (physical(entity) || entity.contains("parentId")) { throw Error("validation_error", "Camera-relative models must be nonphysical roots", "/scenes/expanded/visual/cameraRelative"); }
            }
        }
        if (!cameraTargetFound) { throw Error("validation_error", "First-person camera target does not exist in scene", "/camera/targetId"); }
        if (document.at("dimension") == "2d") {
            const auto gravity = scene.value("gravity", document.value("gravity", Json{{"x", 0}, {"y", -9.81}}));
            if (expanded.size() > 20000) {
                throw Error("resource_limit", "2D entity capacity exceeded");
            }
            std::vector<RuntimeEntity2D> typedExpanded;
            typedExpanded.reserve(expanded.size());
            for (const auto &entity : expanded) {
                checkCancellation();
                typedExpanded.push_back(boundary::runtimeEntity2DFromJson(entity));
            }
            // Construct the same spatial backend before commit so resource limits,
            // translated coordinates and tile indexing cannot drift from admission.
            const World2D admitted(typedExpanded, schema::fromJson_NativeGame2dVector(gravity));
        }
        for (const auto& entity : expanded) {
            if (entity.at("id") == healthTarget) { healthTargetFound = true; }
            if (document.at("dimension") == "2d") {
                for (const auto* field : {"sprite", "tilemap"}) {
                    if (entity.contains(field)) {
                        const auto id = entity.at(field).at("assetId").get<std::string>();
                        if (!assets.contains(id) || document.at("assets")[assets.at(id)].at("kind") != "image") { throw Error("validation_error", "Expanded 2D visual requires an image asset", "/assets"); }
                    }
                }
            }
        }
    }
    if (!healthTargetFound) { throw Error("validation_error", "Health entity does not exist", "/healthEntityId"); }
    return document;
}
namespace {
schema::NativeGameDocument decodeValidatedDocument(const Json& normalized) {
    auto typed = schema::fromJson_NativeGameDocument(normalized);
    if (std::holds_alternative<schema::OpaqueJson>(typed)) {
        throw Error("validation_error", "Unsupported document dimension");
    }
    return typed;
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
std::string_view runtimeEntityId(const RuntimeEntity& entity) noexcept {
    return std::visit([](const auto& item) -> std::string_view { return item.authored.id; }, entity);
}
bool physical3d(const schema::NativeGameEntity& entity) noexcept {
    return entity.body.has_value() || entity.collider.has_value() || entity.character.has_value();
}
template <typename EntityT, typename OverrideT>
EntityT applyOverrideTyped(EntityT entity, const OverrideT& ov) {
    if (ov.name.has_value()) {
        entity.name = *ov.name;
        entity.omittedFields_.reset(1);
    }
    if (ov.transform.has_value()) {
        entity.transform = *ov.transform;
        entity.omittedFields_.reset(3);
    }
    if (ov.props.has_value()) {
        for (const auto& [key, value] : *ov.props) {
            entity.props[key] = value;
        }
        entity.omittedFields_.reset(4);
    }
    if (ov.behaviors.has_value()) {
        entity.behaviors = *ov.behaviors;
        entity.omittedFields_.reset(6);
    }
    if (ov.assetIds.has_value()) {
        entity.assetIds = *ov.assetIds;
        entity.omittedFields_.reset(5);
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
        if (ov.behaviors.has_value()) { total += estimateBehaviorsBytes(*ov.behaviors); }
        if (ov.assetIds.has_value()) {
            for (const auto& assetId : *ov.assetIds) { total += assetId.size() + 4; }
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
    if (entity.body.has_value()) { total += 48; }
    if (entity.collider.has_value()) {
        if (const auto* mesh = std::get_if<schema::NativeGameColliderOption1>(&*entity.collider)) {
            total += 64 + mesh->vertices.size() * 24 + mesh->indices.size() * 8;
        } else {
            total += 64;
        }
    }
    if (entity.character.has_value()) { total += 48; }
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
    return total;
}
template <typename DocT, typename RuntimeEntityT>
std::vector<RuntimeEntity> resolvePrefabsTypedImpl(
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

    std::vector<RuntimeEntity> result;
    result.reserve(selectedScene->entities.size());
    std::vector<PendingEntity> pending;
    pending.reserve(selectedScene->entities.size());
    std::unordered_set<std::string> ids;
    ids.reserve(selectedScene->entities.size());
    std::size_t bytes = 0;
    std::size_t pendingBytes = 0;
    constexpr std::size_t byteBudget = 16 * 1024 * 1024;

    auto enqueue = [&](EntityT child) {
        const std::size_t size = estimateEntityBytes(child);
        if (size > byteBudget - pendingBytes) {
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
                child.omittedFields_.reset(0);
                child.parentId = child.parentId.has_value()
                    ? (id + ":" + *child.parentId)
                    : id;
                enqueue(std::move(child));
            }
            entity.prefabId.reset();
            entity.prefabOverrides.clear();
            entity.omittedFields_.reset(2);
        }

        const std::size_t entityBytes = estimateEntityBytes(entity);
        if (entityBytes > byteBudget - bytes) {
            throw Error("resource_limit", "Expanded scene exceeds 16 MiB budget");
        }
        bytes += entityBytes;
        RuntimeEntityT runtime;
        runtime.authored = std::move(entity);
        result.emplace_back(std::move(runtime));
    }

    return result;
}
} // namespace
schema::NativeGameDocument validateDocumentTyped(const Json& rawDocument) {
    return decodeValidatedDocument(validateDocument(rawDocument));
}
std::vector<RuntimeEntity> resolvePrefabsTyped(
    const schema::NativeGameDocument& document,
    const std::string& sceneId) {
    if (const auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&document)) {
        return resolvePrefabsTypedImpl<schema::NativeGame3dDocument, RuntimeEntity3D>(
            *doc3d, sceneId, 100000);
    }
    if (const auto* doc2d = std::get_if<schema::NativeGame2dDocument>(&document)) {
        return resolvePrefabsTypedImpl<schema::NativeGame2dDocument, RuntimeEntity2D>(
            *doc2d, sceneId, 20000);
    }
    throw Error("validation_error", "Unsupported document dimension");
}
Json resolvePrefabs(const Json& document, const std::string& sceneId) {
    const Json* selectedScene = nullptr;
    for (const auto& scene : document.at("scenes")) { if (scene.at("id") == sceneId) { selectedScene = &scene; break; } }
    if (!selectedScene) { throw Error("validation_error", "Scene does not exist: " + sceneId); }
    const auto& scene = *selectedScene;
    std::unordered_map<std::string, const Json*> prefabIndex;
    for (const auto& prefab : document.at("prefabs")) { prefabIndex.emplace(prefab.at("id").get<std::string>(), &prefab); }
    Json result = Json::array();
    std::vector<Json> pending;
    std::unordered_set<std::string> ids;
    std::size_t bytes = 0;
    std::size_t pendingBytes = 0;
    const std::size_t entityBudget = document.at("dimension") == "2d" ? 20000 : 100000;
    constexpr std::size_t byteBudget = 16 * 1024 * 1024;
    auto enqueue = [&](Json child) {
        const auto size = child.dump().size();
        if (size > byteBudget - pendingBytes) { throw Error("resource_limit", "Prefab expansion work exceeds 16 MiB budget"); }
        pendingBytes += size;
        pending.push_back(std::move(child));
    };
    for (auto it = scene.at("entities").rbegin(); it != scene.at("entities").rend(); ++it) { enqueue(*it); }
    while (!pending.empty()) {
        checkCancellation();
        auto entity = std::move(pending.back()); pending.pop_back();
        pendingBytes -= entity.dump().size();
        if (result.size() >= entityBudget) { throw Error("resource_limit", "Expanded scene exceeds entity budget"); }
        const auto id = entity.at("id").get<std::string>();
        if (!ids.insert(id).second) { throw Error("validation_error", "Expanded prefab identity collision: " + id); }
        if (entity.contains("prefabId")) {
            const auto prefabId = entity.at("prefabId").get<std::string>();
            const auto foundPrefab = prefabIndex.find(prefabId);
            if (foundPrefab == prefabIndex.end()) { throw Error("validation_error", "Prefab does not exist: " + prefabId); }
            const auto& prefab = *foundPrefab->second;
            Index overrides;
            for (std::size_t i = 0; i < entity.at("prefabOverrides").size(); ++i) { overrides.emplace(entity.at("prefabOverrides")[i].at("entityId").get<std::string>(), i); }
            if (prefab.at("entities").size() > entityBudget - result.size() - pending.size() - 1) {
                throw Error("resource_limit", "Expanded scene exceeds entity budget");
            }
            for (auto it = prefab.at("entities").rbegin(); it != prefab.at("entities").rend(); ++it) {
                const auto found = overrides.find(it->at("id").get<std::string>());
                auto child = found == overrides.end() ? *it : applyOverride(*it, Json::array({entity.at("prefabOverrides")[found->second]}));
                child["id"] = id + ":" + child.at("id").get<std::string>();
                child["parentId"] = child.contains("parentId") ? id + ":" + child.at("parentId").get<std::string>() : id;
                enqueue(std::move(child));
            }
            entity.erase("prefabId");
            entity["prefabOverrides"] = Json::array();
        }
        const auto entityBytes = entity.dump().size();
        if (entityBytes > byteBudget - bytes) { throw Error("resource_limit", "Expanded scene exceeds 16 MiB budget"); }
        bytes += entityBytes;
        result.push_back(std::move(entity));
    }
    return result;
}
namespace {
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
}
Json validateAndExpandSpawnEntity(const Json& document, const Json& liveEntities, Json entity) {
    const bool is2D = document.at("dimension") == "2d";
    entity = normalizeSchema(entitySubSchema(is2D), std::move(entity));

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
        const auto id = e.at("id").get<std::string>();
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
            if (physical(e)) {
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
                if (e.contains("body")) { boundedVector(e.at("body").at("velocity")); }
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
                if (physical(e) || e.contains("parentId")) {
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

    const std::size_t entityBudget = is2D ? 20000 : 100000;
    constexpr std::size_t byteBudget = 16 * 1024 * 1024;
    Json created = Json::array();
    std::vector<Json> pending;
    std::unordered_set<std::string> createdIds;
    std::size_t bytes = 0;
    std::size_t pendingBytes = 0;
    auto enqueue = [&](Json child) {
        const auto size = child.dump().size();
        if (size > byteBudget - pendingBytes) { throw Error("resource_limit", "Prefab expansion work exceeds 16 MiB budget"); }
        pendingBytes += size;
        pending.push_back(std::move(child));
    };
    enqueue(std::move(entity));
    while (!pending.empty()) {
        checkCancellation();
        auto current = std::move(pending.back()); pending.pop_back();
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
                if (!templateIds.contains(target)) { throw Error("validation_error", "Override target does not exist", "/spawn/prefabOverrides"); }
                if (!prefabOverrides.emplace(target, i).second) { throw Error("validation_error", "Duplicate override target", "/spawn/prefabOverrides"); }
            }
            if (prefab.at("entities").size() > entityBudget - liveEntities.size() - created.size() - pending.size() - 1) {
                throw Error("resource_limit", "Expanded scene exceeds entity budget");
            }
            for (auto it = prefab.at("entities").rbegin(); it != prefab.at("entities").rend(); ++it) {
                const auto found = prefabOverrides.find(it->at("id").get<std::string>());
                auto child = found == prefabOverrides.end() ? *it : applyOverride(*it, Json::array({current.at("prefabOverrides")[found->second]}));
                child["id"] = id + ":" + child.at("id").get<std::string>();
                child["parentId"] = child.contains("parentId") ? id + ":" + child.at("parentId").get<std::string>() : id;
                enqueue(std::move(child));
            }
            current.erase("prefabId");
            current["prefabOverrides"] = Json::array();
        }
        const auto entityBytes = current.dump().size();
        if (entityBytes > byteBudget - bytes) { throw Error("resource_limit", "Expanded scene exceeds 16 MiB budget"); }
        bytes += entityBytes;
        created.push_back(std::move(current));
    }
    return created;
}
namespace {
using AssetKindMap = std::unordered_map<std::string_view, schema::NativeGameAssetKind>;

void validateSpawnEntity3D(const schema::NativeGameEntity& entity, const AssetKindMap& /*assetKinds*/) {
    auto finite3 = [](const std::array<double, 3>& vec, const char* path) {
        for (const double value : vec) {
            if (!std::isfinite(value)) {
                throw Error("validation_error", "Transform vector must be finite", path);
            }
        }
    };
    finite3(entity.transform.position, "/spawn/transform/position");
    finite3(entity.transform.scale, "/spawn/transform/scale");
    double norm = 0.0;
    for (const double value : entity.transform.rotation) {
        if (!std::isfinite(value)) {
            throw Error("validation_error", "Rotation quaternion must be finite", "/spawn/transform/rotation");
        }
        norm += value * value;
    }
    if (std::abs(norm - 1.0) > 0.0001) {
        throw Error("validation_error", "Rotation quaternion must be normalized", "/spawn/transform/rotation");
    }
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
            if (!std::isfinite(entity.body->mass) || entity.body->mass <= 0.0 || entity.body->mass > 1000000.0) {
                throw Error("validation_error", "Body mass out of range", "/spawn/body/mass");
            }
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
                for (const int64_t value : mesh->indices) {
                    if (value < 0 || static_cast<std::size_t>(value) >= mesh->vertices.size()) {
                        throw Error("validation_error", "Mesh index out of range", "/spawn/collider");
                    }
                }
                for (const auto& vertex : mesh->vertices) {
                    boundedVector(vertex);
                }
            } else {
                throw Error("validation_error", "Invalid collider", "/spawn/collider");
            }
        }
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

    constexpr std::size_t byteBudget = 16 * 1024 * 1024;
    std::vector<RuntimeEntity> created;
    std::vector<PendingItem> pending;
    std::unordered_set<std::string> createdIds;
    std::size_t bytes = 0;
    std::size_t pendingBytes = 0;

    auto enqueue = [&](EntityT child, std::vector<std::string_view> chain) {
        const std::size_t size = estimateEntityBytes(child);
        if (size > byteBudget - pendingBytes) {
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
                child.omittedFields_.reset(0);
                child.parentId = child.parentId.has_value()
                    ? (id + ":" + *child.parentId)
                    : id;
                enqueue(std::move(child), childChain);
            }
            current.prefabId.reset();
            current.prefabOverrides.clear();
            current.omittedFields_.reset(2);
        }

        const std::size_t entityBytes = estimateEntityBytes(current);
        if (entityBytes > byteBudget - bytes) {
            throw Error("resource_limit", "Expanded scene exceeds 16 MiB budget");
        }
        bytes += entityBytes;
        RuntimeEntityT runtime;
        runtime.authored = std::move(current);
        created.emplace_back(std::move(runtime));
    }

    return created;
}

template <typename OpT>
void ensureOpKind(OpT& op, std::string_view expected) {
    if (op.kind.empty()) {
        op.kind = std::string(expected);
    } else if (op.kind != expected) {
        throw Error("validation_error", "Operation kind mismatch");
    }
    op.omittedFields_.reset(0);
}

void normalizeOp3d(schema::NativeGameOperation& op) {
    std::visit([](auto& item) {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, schema::NativeGameOperationAddScene>) { ensureOpKind(item, "addScene"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScene>) { ensureOpKind(item, "removeScene"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationAddEntity>) { ensureOpKind(item, "addEntity"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationUpdateEntity>) { ensureOpKind(item, "updateEntity"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveEntity>) { ensureOpKind(item, "removeEntity"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationCloneEntity>) { ensureOpKind(item, "cloneEntity"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationAddPrefab>) { ensureOpKind(item, "addPrefab"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemovePrefab>) { ensureOpKind(item, "removePrefab"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetScript>) { ensureOpKind(item, "setScript"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScript>) { ensureOpKind(item, "removeScript"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetAsset>) { ensureOpKind(item, "setAsset"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveAsset>) { ensureOpKind(item, "removeAsset"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetInputActions>) { ensureOpKind(item, "setInputActions"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetTitle>) { ensureOpKind(item, "setTitle"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationReplaceDocument>) { ensureOpKind(item, "replaceDocument"); }
        else { throw Error("validation_error", "Unsupported document operation"); }
    }, op);
}

void normalizeOp2d(schema::NativeGame2dOperation& op) {
    std::visit([](auto& item) {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, schema::NativeGame2dOperationSetAsset>) { ensureOpKind(item, "setAsset"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScene>) { ensureOpKind(item, "removeScene"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveEntity>) { ensureOpKind(item, "removeEntity"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationCloneEntity>) { ensureOpKind(item, "cloneEntity"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemovePrefab>) { ensureOpKind(item, "removePrefab"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetScript>) { ensureOpKind(item, "setScript"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveScript>) { ensureOpKind(item, "removeScript"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationRemoveAsset>) { ensureOpKind(item, "removeAsset"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetInputActions>) { ensureOpKind(item, "setInputActions"); }
        else if constexpr (std::is_same_v<T, schema::NativeGameOperationSetTitle>) { ensureOpKind(item, "setTitle"); }
        else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationAddScene>) { ensureOpKind(item, "addScene"); }
        else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationAddEntity>) { ensureOpKind(item, "addEntity"); }
        else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationUpdateEntity>) { ensureOpKind(item, "updateEntity"); }
        else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationAddPrefab>) { ensureOpKind(item, "addPrefab"); }
        else if constexpr (std::is_same_v<T, schema::NativeGame2dOperationReplaceDocument>) { ensureOpKind(item, "replaceDocument"); }
        else { throw Error("validation_error", "Unsupported document operation"); }
    }, op);
}

TypedOperations decodeOperations(const Json& operations, bool is2D) {
    if (is2D) {
        std::vector<schema::NativeGame2dOperation> out;
        out.reserve(operations.size());
        for (const auto& op : operations) {
            out.push_back(schema::fromJson_NativeGame2dOperation(op));
        }
        return out;
    }
    std::vector<schema::NativeGameOperation> out;
    out.reserve(operations.size());
    for (const auto& op : operations) {
        out.push_back(schema::fromJson_NativeGameOperation(op));
    }
    return out;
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
} // namespace

std::vector<RuntimeEntity> validateAndExpandSpawnEntityTyped(
    const schema::NativeGameDocument& document,
    std::span<const RuntimeEntity> liveEntities,
    const schema::NativeGameEntity& entity) {
    const auto* doc3d = std::get_if<schema::NativeGame3dDocument>(&document);
    if (!doc3d) {
        throw Error("validation_error", "3D spawn requires a 3D document");
    }
    return validateAndExpandSpawnEntityTypedImpl<schema::NativeGame3dDocument, schema::NativeGameEntity, RuntimeEntity3D>(
        *doc3d, liveEntities, entity, 100000, validateSpawnEntity3D);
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
        *doc2d, liveEntities, entity, 20000, validateSpawnEntity2D);
}

Document::Document(Json document)
    : document_(validateDocument(std::move(document))),
      typed_(decodeValidatedDocument(document_)) {}

Document::Document(schema::NativeGameDocument document)
    : Document(schema::toJson_NativeGameDocument(document)) {}

void Document::checkRevision(std::uint64_t expected) const {
    if (document_.at("revision").get<std::uint64_t>() != expected) { throw Error("conflict", "Document revision changed"); }
}
Json Document::commit(Json candidate, const Json& operations, bool history) {
    candidate = validateDocument(std::move(candidate));
    const auto revision = document_.at("revision").get<std::uint64_t>();
    if (revision >= 9007199254740991ULL) { throw Error("resource_limit", "Revision exhausted"); }
    const Json inverse = Json::array({Json{{"kind", "replaceDocument"}, {"document", document_}}});
    checkCancellation();
    candidate["revision"] = revision + 1;
    auto candidateTyped = decodeValidatedDocument(candidate);
    if (history) { past_.push_back(document_);
        std::size_t bytes = 0;
        for (const auto& saved : past_) { bytes += saved.dump().size(); }
        while (past_.size() > 64 || (bytes > 8 * 1024 * 1024 && past_.size() > 1)) { bytes -= past_.front().dump().size(); past_.pop_front(); }
        future_.clear(); }
    document_ = std::move(candidate);
    typed_ = std::move(candidateTyped);
    return Json{{"document", document_}, {"revision", revision + 1}, {"operations", operations}, {"inverseOperations", inverse}};
}
Json Document::transact(const Json& transaction) {
    const auto normalized = normalizeSchema(transactionSchema(document_.value("dimension", std::string("3d"))), transaction);
    checkRevision(normalized.at("expectedRevision"));
    auto candidate = document_;
    for (const auto& op : normalized.at("operations")) { operation(candidate, op); }
    return commit(std::move(candidate), normalized.at("operations"), true);
}
Json Document::undo(std::uint64_t expectedRevision) {
    checkRevision(expectedRevision);
    if (past_.empty()) { throw Error("validation_error", "Nothing to undo"); }
    auto candidate = past_.back();
    auto result = commit(candidate, Json::array({Json{{"kind", "replaceDocument"}, {"document", candidate}}}), false);
    future_.push_back(result.at("inverseOperations")[0].at("document")); past_.pop_back(); return result;
}
Json Document::redo(std::uint64_t expectedRevision) {
    checkRevision(expectedRevision);
    if (future_.empty()) { throw Error("validation_error", "Nothing to redo"); }
    auto candidate = future_.back();
    auto result = commit(candidate, Json::array({Json{{"kind", "replaceDocument"}, {"document", candidate}}}), false);
    past_.push_back(result.at("inverseOperations")[0].at("document")); future_.pop_back(); return result;
}
DocumentTransactionResult Document::transactTyped(const TypedTransaction& transaction) {
    const bool is2D = std::holds_alternative<schema::NativeGame2dDocument>(typed_);
    Json txJson;
    if (const auto* tx3d = std::get_if<schema::NativeGameTransaction>(&transaction)) {
        if (is2D) { throw Error("validation_error", "2D document requires a 2D transaction"); }
        auto normalized = *tx3d;
        for (auto& op : normalized.operations) { normalizeOp3d(op); }
        txJson = schema::toJson_NativeGameTransaction(normalized);
    } else {
        const auto& tx2d = std::get<schema::NativeGame2dTransaction>(transaction);
        if (!is2D) { throw Error("validation_error", "3D document requires a 3D transaction"); }
        auto normalized = tx2d;
        for (auto& op : normalized.operations) { normalizeOp2d(op); }
        txJson = schema::toJson_NativeGame2dTransaction(normalized);
    }
    auto previousTyped = typed_;
    const Json result = transact(txJson);
    return DocumentTransactionResult{
        .document = typed_,
        .revision = result.at("revision").get<std::uint64_t>(),
        .operations = decodeOperations(result.at("operations"), is2D),
        .inverseOperations = makeReplaceInverse(std::move(previousTyped)),
    };
}
DocumentTransactionResult Document::undoTyped(std::uint64_t expectedRevision) {
    checkRevision(expectedRevision);
    if (past_.empty()) { throw Error("validation_error", "Nothing to undo"); }
    const bool is2D = std::holds_alternative<schema::NativeGame2dDocument>(typed_);
    auto previousTyped = typed_;
    const Json result = undo(expectedRevision);
    return DocumentTransactionResult{
        .document = typed_,
        .revision = result.at("revision").get<std::uint64_t>(),
        .operations = decodeOperations(result.at("operations"), is2D),
        .inverseOperations = makeReplaceInverse(std::move(previousTyped)),
    };
}
DocumentTransactionResult Document::redoTyped(std::uint64_t expectedRevision) {
    checkRevision(expectedRevision);
    if (future_.empty()) { throw Error("validation_error", "Nothing to redo"); }
    const bool is2D = std::holds_alternative<schema::NativeGame2dDocument>(typed_);
    auto previousTyped = typed_;
    const Json result = redo(expectedRevision);
    return DocumentTransactionResult{
        .document = typed_,
        .revision = result.at("revision").get<std::uint64_t>(),
        .operations = decodeOperations(result.at("operations"), is2D),
        .inverseOperations = makeReplaceInverse(std::move(previousTyped)),
    };
}
}
