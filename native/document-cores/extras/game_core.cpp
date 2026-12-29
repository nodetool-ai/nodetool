#include "extras/extras_internal.h"

#include <unordered_map>
#include <unordered_set>

namespace nodetool::document_cores::extras::detail {

namespace {

void ensureGameStructure(Ordered& doc) {
    if (!doc.contains("scenes") || !doc["scenes"].is_array()) {
        Ordered mainScene = Ordered::object();
        mainScene["id"] = "main";
        mainScene["name"] = "main";
        mainScene["entities"] = Ordered::array();
        doc["scenes"] = Ordered::array({std::move(mainScene)});
    }
    if (!doc.contains("entrySceneId") || !doc["entrySceneId"].is_string()) {
        if (!doc["scenes"].empty() && doc["scenes"][0].is_object() &&
            doc["scenes"][0].contains("id") && doc["scenes"][0]["id"].is_string()) {
            doc["entrySceneId"] = doc["scenes"][0]["id"];
        } else {
            doc["entrySceneId"] = "main";
        }
    }
    if (!doc.contains("assets") || !doc["assets"].is_object()) {
        doc["assets"] = Ordered::object();
    }
}

std::vector<std::string> collectSceneIds(const Ordered& scenes) {
    std::vector<std::string> ids;
    ids.reserve(scenes.size());
    for (const auto& s : scenes) {
        ids.push_back(s.is_object() ? s.value("id", std::string{}) : std::string{});
    }
    return ids;
}

std::vector<std::string> collectEntityIds(const Ordered& entities) {
    std::vector<std::string> ids;
    ids.reserve(entities.size());
    for (const auto& e : entities) {
        ids.push_back(e.is_object() ? e.value("id", std::string{}) : std::string{});
    }
    return ids;
}

struct EntityLocation {
    std::size_t sceneIdx = 0;
    std::size_t entityIdx = 0;
};

std::optional<std::size_t> findSceneIndex(
    const Ordered& doc,
    std::string_view sceneId,
    OpError& err) {
    const auto ids = collectSceneIds(doc["scenes"]);
    return resolveIdIndex(ids, sceneId, err, "Scene");
}

std::optional<EntityLocation> findEntityLocation(
    const Ordered& doc,
    std::string_view entityId,
    const std::optional<std::string>& sceneId,
    OpError& err) {
    const Ordered& scenes = doc["scenes"];
    if (sceneId.has_value()) {
        const auto sIdx = findSceneIndex(doc, *sceneId, err);
        if (!sIdx.has_value()) {
            return std::nullopt;
        }
        const Ordered& scene = scenes[*sIdx];
        if (!scene.contains("entities") || !scene["entities"].is_array()) {
            err = OpError{"not_found", "Entity not found: " + std::string(entityId)};
            return std::nullopt;
        }
        const auto eIds = collectEntityIds(scene["entities"]);
        const auto eIdx = resolveIdIndex(eIds, entityId, err, "Entity");
        if (!eIdx.has_value()) {
            return std::nullopt;
        }
        return EntityLocation{*sIdx, *eIdx};
    }

    std::optional<EntityLocation> found;
    for (std::size_t s = 0; s < scenes.size(); ++s) {
        if (!scenes[s].is_object() || !scenes[s].contains("entities") || !scenes[s]["entities"].is_array()) {
            continue;
        }
        const auto eIds = collectEntityIds(scenes[s]["entities"]);
        OpError probeErr;
        const auto eIdx = resolveIdIndex(eIds, entityId, probeErr, "Entity");
        if (probeErr.code == "ambiguous_id") {
            err = probeErr;
            return std::nullopt;
        }
        if (eIdx.has_value()) {
            if (found.has_value()) {
                err = OpError{"ambiguous_id", "Entity exists in multiple scenes; pass scene_id: " + std::string(entityId)};
                return std::nullopt;
            }
            found = EntityLocation{s, *eIdx};
        }
    }
    if (!found.has_value()) {
        err = OpError{"not_found", "Entity not found: " + std::string(entityId)};
    }
    return found;
}

std::optional<std::string> optionalSceneId(const Ordered& op) {
    if (op.contains("scene_id") && op["scene_id"].is_string() && !op["scene_id"].get<std::string>().empty()) {
        return op["scene_id"].get<std::string>();
    }
    return std::nullopt;
}

Ordered* lightsArrayOf(Ordered& scene, OpError& err) {
    if (!scene.contains("lighting") || !scene["lighting"].is_object()) {
        err = OpError{"invalid_state", "Scene has no lighting"};
        return nullptr;
    }
    Ordered& lighting = scene["lighting"];
    if (lighting.contains("points") && lighting["points"].is_array()) {
        return &lighting["points"];
    }
    if (lighting.contains("lights") && lighting["lights"].is_array()) {
        return &lighting["lights"];
    }
    lighting["points"] = Ordered::array();
    return &lighting["points"];
}

bool isGame3d(const Ordered& doc) {
    if (!doc.is_object()) {
        return false;
    }
    if (doc.contains("schemaVersion") && doc["schemaVersion"].is_number_integer() &&
        doc["schemaVersion"].get<int>() == 3) {
        return true;
    }
    if (doc.contains("version") && doc["version"].is_number_integer() &&
        doc["version"].get<int>() == 3) {
        return true;
    }
    if (doc.contains("mode") && doc["mode"].is_string() &&
        doc["mode"].get<std::string>() == "3d") {
        return true;
    }
    if (doc.contains("presentation") || doc.contains("inputAxes") ||
        doc.contains("collisionMatrix") || doc.contains("physicsMaterials")) {
        return true;
    }
    if (doc.contains("scenes") && doc["scenes"].is_array()) {
        for (const auto& s : doc["scenes"]) {
            if (!s.is_object() || !s.contains("entities") || !s["entities"].is_array()) {
                continue;
            }
            for (const auto& e : s["entities"]) {
                if (e.is_object() && e.contains("transform3d") && !e.contains("transform2d")) {
                    return true;
                }
            }
        }
    }
    return false;
}

bool validateFiniteVecObj(const Ordered& obj, bool requireZ, OpError& err, std::string_view label) {
    if (!obj.is_object()) {
        err = OpError{"invalid_argument", std::string(label) + " must be an object"};
        return false;
    }
    for (const char* axis : {"x", "y"}) {
        if (obj.contains(axis) && !isFiniteJsonNumber(obj[axis])) {
            err = OpError{"invalid_argument", std::string(label) + "." + axis + " must be a finite number"};
            return false;
        }
    }
    if (requireZ && obj.contains("z") && !isFiniteJsonNumber(obj["z"])) {
        err = OpError{"invalid_argument", std::string(label) + ".z must be a finite number"};
        return false;
    }
    return true;
}

bool applyEntityDefaultsAndValidate(Ordered& entity, bool is3d, OpError& err) {
    if (!entity.is_object()) {
        err = OpError{"invalid_argument", "Entity must be an object"};
        return false;
    }
    if (!entity.contains("id") || !entity["id"].is_string() || entity["id"].get<std::string>().empty()) {
        err = OpError{"invalid_argument", "Entity requires non-empty string 'id'"};
        return false;
    }
    if (!entity.contains("name")) {
        entity["name"] = "";
    } else if (!entity["name"].is_string()) {
        err = OpError{"invalid_argument", "Entity 'name' must be a string"};
        return false;
    }
    if (!entity.contains("behaviors")) {
        entity["behaviors"] = Ordered::array();
    } else if (!entity["behaviors"].is_array()) {
        err = OpError{"invalid_argument", "Entity 'behaviors' must be an array"};
        return false;
    } else {
        for (const auto& b : entity["behaviors"]) {
            if (!b.is_object()) {
                err = OpError{"invalid_argument", "Entity behavior entries must be objects"};
                return false;
            }
        }
    }
    if (entity.contains("templateOnly") && !entity["templateOnly"].is_boolean()) {
        err = OpError{"invalid_argument", "Entity 'templateOnly' must be a boolean"};
        return false;
    }
    if (entity.contains("parentId") && !entity["parentId"].is_null() && !entity["parentId"].is_string()) {
        err = OpError{"invalid_argument", "Entity 'parentId' must be a string or null"};
        return false;
    }

    const bool entityIs3d = is3d || (entity.contains("transform3d") && !entity.contains("transform2d"));
    if (entityIs3d) {
        if (!entity.contains("transform3d")) {
            Ordered t3 = Ordered::object();
            Ordered pos = Ordered::object();
            pos["x"] = 0;
            pos["y"] = 0;
            pos["z"] = 0;
            t3["position"] = std::move(pos);
            entity["transform3d"] = std::move(t3);
        } else {
            if (!entity["transform3d"].is_object()) {
                err = OpError{"invalid_argument", "Entity 'transform3d' must be an object"};
                return false;
            }
            Ordered& t3 = entity["transform3d"];
            if (!t3.contains("position")) {
                Ordered pos = Ordered::object();
                pos["x"] = 0;
                pos["y"] = 0;
                pos["z"] = 0;
                t3["position"] = std::move(pos);
            } else if (t3["position"].is_object()) {
                if (!validateFiniteVecObj(t3["position"], true, err, "transform3d.position")) {
                    return false;
                }
            } else if (t3["position"].is_array() && t3["position"].size() == 3U) {
                for (const auto& elem : t3["position"]) {
                    if (!isFiniteJsonNumber(elem)) {
                        err = OpError{"invalid_argument", "transform3d.position elements must be finite numbers"};
                        return false;
                    }
                }
            } else {
                err = OpError{"invalid_argument", "transform3d.position must be {x,y,z} or a 3-element numeric array"};
                return false;
            }
        }
    } else {
        if (!entity.contains("templateOnly")) {
            entity["templateOnly"] = false;
        }
        if (!entity.contains("transform2d")) {
            Ordered t2 = Ordered::object();
            t2["x"] = 0;
            t2["y"] = 0;
            entity["transform2d"] = std::move(t2);
        } else {
            if (!validateFiniteVecObj(entity["transform2d"], false, err, "transform2d")) {
                return false;
            }
            if (!entity["transform2d"].contains("x")) {
                entity["transform2d"]["x"] = 0;
            }
            if (!entity["transform2d"].contains("y")) {
                entity["transform2d"]["y"] = 0;
            }
        }
    }
    return true;
}

bool validateGameDocumentStructure(const Ordered& doc, OpError& err) {
    if (!doc.is_object()) {
        err = OpError{"invalid_document", "Game document must be a JSON object"};
        return false;
    }
    if (!doc.contains("scenes") || !doc["scenes"].is_array() || doc["scenes"].empty()) {
        err = OpError{"invalid_document", "Game document requires a non-empty 'scenes' array"};
        return false;
    }
    std::unordered_set<std::string> sceneIds;
    for (const auto& s : doc["scenes"]) {
        if (!s.is_object() || !s.contains("id") || !s["id"].is_string() || s["id"].get<std::string>().empty()) {
            err = OpError{"invalid_document", "Each scene must be an object with non-empty string 'id'"};
            return false;
        }
        const std::string sid = s["id"].get<std::string>();
        if (!sceneIds.insert(sid).second) {
            err = OpError{"duplicate_id", "Duplicate scene id: " + sid};
            return false;
        }
        if (s.contains("entities")) {
            if (!s["entities"].is_array()) {
                err = OpError{"invalid_document", "Scene 'entities' must be an array"};
                return false;
            }
            std::unordered_set<std::string> entIds;
            for (const auto& e : s["entities"]) {
                if (!e.is_object() || !e.contains("id") || !e["id"].is_string() || e["id"].get<std::string>().empty()) {
                    err = OpError{"invalid_document", "Each entity must be an object with non-empty string 'id'"};
                    return false;
                }
                const std::string eid = e["id"].get<std::string>();
                if (!entIds.insert(eid).second) {
                    err = OpError{"duplicate_id", "Duplicate entity id in scene " + sid + ": " + eid};
                    return false;
                }
            }
        }
    }
    if (doc.contains("entrySceneId")) {
        if (!doc["entrySceneId"].is_string() || !sceneIds.contains(doc["entrySceneId"].get<std::string>())) {
            err = OpError{"invalid_document", "entrySceneId must reference an existing scene"};
            return false;
        }
    }
    if (doc.contains("assets") && !doc["assets"].is_object()) {
        err = OpError{"invalid_document", "Game 'assets' must be an object"};
        return false;
    }
    return true;
}

bool sceneReferencesRemovedEntities(
    const Ordered& entities,
    const std::unordered_set<std::string>& removed,
    OpError& err) {
    for (const auto& candidate : entities) {
        if (!candidate.is_object()) {
            continue;
        }
        const std::string cid = candidate.value("id", std::string{});
        if (removed.contains(cid)) {
            continue;
        }
        if (candidate.contains("behaviors") && candidate["behaviors"].is_array()) {
            for (const auto& b : candidate["behaviors"]) {
                if (!b.is_object()) {
                    continue;
                }
                if (b.value("kind", std::string{}) == "spawn" &&
                    b.contains("prefabId") && b["prefabId"].is_string() &&
                    removed.contains(b["prefabId"].get<std::string>())) {
                    err = OpError{"conflict", "Behavior on " + cid + " still references " + b["prefabId"].get<std::string>()};
                    return true;
                }
            }
        }
        if (candidate.contains("decal3d") && candidate["decal3d"].is_object() &&
            candidate["decal3d"].contains("receiverId") && candidate["decal3d"]["receiverId"].is_string() &&
            removed.contains(candidate["decal3d"]["receiverId"].get<std::string>())) {
            err = OpError{"conflict", "decal3d on " + cid + " still references " + candidate["decal3d"]["receiverId"].get<std::string>()};
            return true;
        }
        if (candidate.contains("camera3d") && candidate["camera3d"].is_object() &&
            candidate["camera3d"].contains("behavior") && candidate["camera3d"]["behavior"].is_object() &&
            candidate["camera3d"]["behavior"].value("kind", std::string{}) == "follow" &&
            candidate["camera3d"]["behavior"].contains("targetId") && candidate["camera3d"]["behavior"]["targetId"].is_string() &&
            removed.contains(candidate["camera3d"]["behavior"]["targetId"].get<std::string>())) {
            err = OpError{"conflict", "camera3d on " + cid + " still references " + candidate["camera3d"]["behavior"]["targetId"].get<std::string>()};
            return true;
        }
    }
    return false;
}

bool documentReferencesAsset(const Ordered& doc, const std::string& slot, std::string& consumerDesc) {
    if (doc.contains("renderEffects") && doc["renderEffects"].is_array()) {
        for (const auto& eff : doc["renderEffects"]) {
            if (eff.is_object() && eff.value("kind", std::string{}) == "lut" &&
                eff.value("assetId", std::string{}) == slot) {
                consumerDesc = "renderEffects";
                return true;
            }
        }
    }
    if (doc.contains("audio") && doc["audio"].is_object() &&
        doc["audio"].contains("mixer") && doc["audio"]["mixer"].is_object() &&
        doc["audio"]["mixer"].contains("assetBuses") && doc["audio"]["mixer"]["assetBuses"].is_object() &&
        doc["audio"]["mixer"]["assetBuses"].contains(slot)) {
        consumerDesc = "audio.mixer.assetBuses";
        return true;
    }
    if (doc.contains("scenes") && doc["scenes"].is_array()) {
        for (const auto& s : doc["scenes"]) {
            if (!s.is_object()) {
                continue;
            }
            if (s.contains("music") && s["music"].is_object() &&
                s["music"].value("assetId", std::string{}) == slot) {
                consumerDesc = "scene " + s.value("id", std::string{}) + " music";
                return true;
            }
            if (s.contains("backgrounds") && s["backgrounds"].is_array()) {
                for (const auto& bg : s["backgrounds"]) {
                    if (bg.is_object() && bg.value("assetId", std::string{}) == slot) {
                        consumerDesc = "background " + bg.value("id", std::string{});
                        return true;
                    }
                }
            }
            if (s.contains("entities") && s["entities"].is_array()) {
                for (const auto& e : s["entities"]) {
                    if (!e.is_object()) {
                        continue;
                    }
                    const std::string eid = e.value("id", std::string{});
                    for (const char* comp : {"sprite", "tilemap", "audioSource", "model3d", "mesh"}) {
                        if (e.contains(comp) && e[comp].is_object() &&
                            e[comp].value("assetId", std::string{}) == slot) {
                            consumerDesc = std::string(comp) + " on entity " + eid;
                            return true;
                        }
                    }
                }
            }
        }
    }
    return false;
}

void remapInternalEntityRefs(Ordered& entity, const std::unordered_map<std::string, std::string>& mapping) {
    if (entity.contains("parentId") && entity["parentId"].is_string()) {
        auto it = mapping.find(entity["parentId"].get<std::string>());
        if (it != mapping.end()) {
            entity["parentId"] = it->second;
        }
    }
    if (entity.contains("behaviors") && entity["behaviors"].is_array()) {
        for (auto& b : entity["behaviors"]) {
            if (b.is_object() && b.value("kind", std::string{}) == "spawn" &&
                b.contains("prefabId") && b["prefabId"].is_string()) {
                auto it = mapping.find(b["prefabId"].get<std::string>());
                if (it != mapping.end()) {
                    b["prefabId"] = it->second;
                }
            }
        }
    }
    if (entity.contains("decal3d") && entity["decal3d"].is_object() &&
        entity["decal3d"].contains("receiverId") && entity["decal3d"]["receiverId"].is_string()) {
        auto it = mapping.find(entity["decal3d"]["receiverId"].get<std::string>());
        if (it != mapping.end()) {
            entity["decal3d"]["receiverId"] = it->second;
        }
    }
    if (entity.contains("camera3d") && entity["camera3d"].is_object() &&
        entity["camera3d"].contains("behavior") && entity["camera3d"]["behavior"].is_object() &&
        entity["camera3d"]["behavior"].value("kind", std::string{}) == "follow" &&
        entity["camera3d"]["behavior"].contains("targetId") && entity["camera3d"]["behavior"]["targetId"].is_string()) {
        auto it = mapping.find(entity["camera3d"]["behavior"]["targetId"].get<std::string>());
        if (it != mapping.end()) {
            entity["camera3d"]["behavior"]["targetId"] = it->second;
        }
    }
}

void applyOffsetToEntity(Ordered& entity, const Ordered& offset) {
    const double dx = offset.value("x", 0.0);
    const double dy = offset.value("y", 0.0);
    const double dz = offset.value("z", 0.0);
    if (entity.contains("transform2d") && entity["transform2d"].is_object()) {
        entity["transform2d"]["x"] = entity["transform2d"].value("x", 0.0) + dx;
        entity["transform2d"]["y"] = entity["transform2d"].value("y", 0.0) + dy;
    } else if (entity.contains("transform3d") && entity["transform3d"].is_object()) {
        Ordered& t3 = entity["transform3d"];
        if (t3.contains("position") && t3["position"].is_object()) {
            t3["position"]["x"] = t3["position"].value("x", 0.0) + dx;
            t3["position"]["y"] = t3["position"].value("y", 0.0) + dy;
            t3["position"]["z"] = t3["position"].value("z", 0.0) + dz;
        } else if (t3.contains("position") && t3["position"].is_array() && t3["position"].size() == 3U) {
            t3["position"][0] = t3["position"][0].get<double>() + dx;
            t3["position"][1] = t3["position"][1].get<double>() + dy;
            t3["position"][2] = t3["position"][2].get<double>() + dz;
        } else {
            Ordered pos = Ordered::object();
            pos["x"] = dx;
            pos["y"] = dy;
            pos["z"] = dz;
            t3["position"] = std::move(pos);
        }
    }
}

} // namespace

Ordered makeDefaultGameDocument() {
    Ordered doc = Ordered::object();
    doc["schemaVersion"] = 1;
    doc["entrySceneId"] = "main";
    Ordered mainScene = Ordered::object();
    mainScene["id"] = "main";
    mainScene["name"] = "main";
    mainScene["entities"] = Ordered::array();
    doc["scenes"] = Ordered::array({std::move(mainScene)});
    doc["assets"] = Ordered::object();
    return doc;
}

bool initGameDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err) {
    if (!parsed.is_object()) {
        err = OpError{"invalid_document", "Game document must be a JSON object"};
        return false;
    }
    outWrapped = false;
    outDoc = parsed;
    ensureGameStructure(outDoc);
    return true;
}

SingleOpResult executeGameOp(
    Ordered& doc,
    bool /*wrapped*/,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    SingleOpResult res;
    if (!op.is_object() || !op.contains("op") || !op["op"].is_string()) {
        res.error = OpError{"invalid_op", "Game op must be an object with string 'op'"};
        return res;
    }
    ensureGameStructure(doc);
    const std::string opName = op["op"].get<std::string>();

    if (opName == "set_document") {
        if (!op.contains("document") || !op["document"].is_object()) {
            res.error = OpError{"invalid_argument", "set_document requires 'document' object"};
            return res;
        }
        Ordered nextDoc = op["document"];
        if (!validateGameDocumentStructure(nextDoc, res.error)) {
            return res;
        }
        ensureGameStructure(nextDoc);
        if (doc.contains("id")) {
            nextDoc["id"] = doc["id"];
        } else {
            nextDoc.erase("id");
        }
        if (doc.contains("revision")) {
            nextDoc["revision"] = doc["revision"];
        } else {
            nextDoc.erase("revision");
        }
        const bool changed = (nextDoc != doc);
        doc = std::move(nextDoc);
        res.ok = true;
        res.changed = changed;
        return res;
    }

    if (opName == "add_scene") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() || op["scene_id"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "add_scene requires non-empty string 'scene_id'"};
            return res;
        }
        const std::string sceneId = op["scene_id"].get<std::string>();
        const auto existingIds = collectSceneIds(doc["scenes"]);
        for (const auto& s : existingIds) {
            if (s == sceneId) {
                res.error = OpError{"duplicate_id", "Scene already exists: " + sceneId};
                return res;
            }
        }
        Ordered scene = (op.contains("scene") && op["scene"].is_object()) ? op["scene"] : Ordered::object();
        scene["id"] = sceneId;
        if (!scene.contains("name") || !scene["name"].is_string()) {
            scene["name"] = sceneId;
        }
        if (!scene.contains("entities") || !scene["entities"].is_array()) {
            scene["entities"] = Ordered::array();
        }
        std::size_t idx = doc["scenes"].size();
        if (op.contains("index")) {
            if (!isNonNegativeIntJson(op["index"], idx) || idx > doc["scenes"].size()) {
                res.error = OpError{"invalid_argument", "add_scene index out of bounds"};
                return res;
            }
        }
        doc["scenes"].insert(doc["scenes"].begin() + static_cast<std::ptrdiff_t>(idx), std::move(scene));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "update_scene") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() ||
            !op.contains("set") || !op["set"].is_object()) {
            res.error = OpError{"invalid_argument", "update_scene requires 'scene_id' and object 'set'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered& scene = doc["scenes"][*sIdx];
        const Ordered before = scene;
        for (const auto& [k, v] : op["set"].items()) {
            if (k == "id") {
                continue;
            }
            if (v.is_null() && (k == "music" || k == "gravity" || k == "backgrounds" || k == "lighting" || k == "ui")) {
                scene.erase(k);
            } else {
                scene[k] = v;
            }
        }
        res.ok = true;
        res.changed = (scene != before);
        return res;
    }

    if (opName == "remove_scene") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string()) {
            res.error = OpError{"invalid_argument", "remove_scene requires string 'scene_id'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        if (doc["scenes"].size() <= 1U) {
            res.error = OpError{"invalid_state", "Cannot remove the last scene"};
            return res;
        }
        const std::string removedId = doc["scenes"][*sIdx].value("id", std::string{});
        for (const auto& scene : doc["scenes"]) {
            if (!scene.is_object() || !scene.contains("entities") || !scene["entities"].is_array()) {
                continue;
            }
            for (const auto& entity : scene["entities"]) {
                if (!entity.is_object() || !entity.contains("behaviors") || !entity["behaviors"].is_array()) {
                    continue;
                }
                for (const auto& b : entity["behaviors"]) {
                    if (b.is_object() && b.value("kind", std::string{}) == "sceneTransition" &&
                        (b.value("sceneId", std::string{}) == removedId ||
                         b.value("scene_id", std::string{}) == removedId)) {
                        res.error = OpError{
                            "conflict",
                            "Transition on " + entity.value("id", std::string{}) + " still references scene " + removedId};
                        return res;
                    }
                }
            }
        }
        doc["scenes"].erase(doc["scenes"].begin() + static_cast<std::ptrdiff_t>(*sIdx));
        if (doc["entrySceneId"].is_string() && doc["entrySceneId"].get<std::string>() == removedId) {
            doc["entrySceneId"] = doc["scenes"][0].value("id", std::string{});
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "add_entity") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() ||
            !op.contains("entity") || !op["entity"].is_object()) {
            res.error = OpError{"invalid_argument", "add_entity requires 'scene_id' and object 'entity'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered& scene = doc["scenes"][*sIdx];
        if (!scene.contains("entities") || !scene["entities"].is_array()) {
            scene["entities"] = Ordered::array();
        }
        Ordered entity = op["entity"];
        std::string eid;
        bool minted = false;
        if (entity.contains("id")) {
            if (!entity["id"].is_string() || entity["id"].get<std::string>().empty()) {
                res.error = OpError{"invalid_argument", "entity.id must be a non-empty string"};
                return res;
            }
            eid = entity["id"].get<std::string>();
        } else {
            eid = mintDeterministicId(idSeed, batchOpIndex, 0U);
            entity["id"] = eid;
            minted = true;
        }
        const auto existingIds = collectEntityIds(scene["entities"]);
        for (const auto& existing : existingIds) {
            if (existing == eid) {
                res.error = OpError{"duplicate_id", "Entity already exists: " + eid};
                return res;
            }
        }
        if (!applyEntityDefaultsAndValidate(entity, isGame3d(doc), res.error)) {
            return res;
        }
        std::size_t idx = scene["entities"].size();
        if (op.contains("index")) {
            if (!isNonNegativeIntJson(op["index"], idx) || idx > scene["entities"].size()) {
                res.error = OpError{"invalid_argument", "add_entity index out of bounds"};
                return res;
            }
        }
        scene["entities"].insert(scene["entities"].begin() + static_cast<std::ptrdiff_t>(idx), std::move(entity));
        if (minted) {
            res.idMap["entity"] = eid;
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "update_entity") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string() ||
            !op.contains("set") || !op["set"].is_object()) {
            res.error = OpError{"invalid_argument", "update_entity requires 'entity_id' and object 'set'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entities = doc["scenes"][loc->sceneIdx]["entities"];
        Ordered& entity = entities[loc->entityIdx];
        const Ordered before = entity;
        const std::string oldId = entity.value("id", std::string{});
        const Ordered& patchSet = op["set"];
        if (patchSet.contains("id")) {
            if (!patchSet["id"].is_string() || patchSet["id"].get<std::string>() != oldId) {
                res.error = OpError{"invalid_argument", "Entity id is immutable and cannot be changed or removed"};
                return res;
            }
        }
        Ordered merged = deepMergeObjects(entity, patchSet);
        for (const char* replaceKey : {"tags", "props"}) {
            if (patchSet.contains(replaceKey)) {
                if (patchSet[replaceKey].is_null()) {
                    merged.erase(replaceKey);
                } else {
                    merged[replaceKey] = patchSet[replaceKey];
                }
            }
        }
        for (const char* nullableKey : {"sprite", "tilemap", "camera2d", "body2d", "collider2d",
                                        "animator", "visualAnimation", "audioSource", "light2d",
                                        "particles", "parentId"}) {
            if (merged.contains(nullableKey) && merged[nullableKey].is_null()) {
                merged.erase(nullableKey);
            }
        }
        merged["id"] = oldId;
        if (!applyEntityDefaultsAndValidate(merged, isGame3d(doc), res.error)) {
            return res;
        }
        entity = std::move(merged);
        res.ok = true;
        res.changed = (entity != before);
        return res;
    }

    if (opName == "remove_entity") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string()) {
            res.error = OpError{"invalid_argument", "remove_entity requires string 'entity_id'"};
            return res;
        }
        const std::string mode = op.value("children", std::string{"remove"});
        if (mode != "remove" && mode != "reparent") {
            res.error = OpError{"invalid_argument", "remove_entity children must be 'remove' or 'reparent'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entities = doc["scenes"][loc->sceneIdx]["entities"];
        const std::string targetId = entities[loc->entityIdx].value("id", std::string{});
        const std::optional<std::string> grandparent =
            (entities[loc->entityIdx].contains("parentId") && entities[loc->entityIdx]["parentId"].is_string())
                ? std::optional<std::string>(entities[loc->entityIdx]["parentId"].get<std::string>())
                : std::nullopt;

        std::unordered_set<std::string> removed;
        removed.insert(targetId);
        if (mode == "remove") {
            bool grew = true;
            while (grew) {
                grew = false;
                for (const auto& e : entities) {
                    if (e.is_object() && e.contains("parentId") && e["parentId"].is_string() &&
                        removed.contains(e["parentId"].get<std::string>())) {
                        const std::string eid = e.value("id", std::string{});
                        if (!eid.empty() && removed.insert(eid).second) {
                            grew = true;
                        }
                    }
                }
            }
        }

        if (sceneReferencesRemovedEntities(entities, removed, res.error)) {
            return res;
        }

        Ordered kept = Ordered::array();
        for (auto& e : entities) {
            const std::string eid = e.value("id", std::string{});
            if (removed.contains(eid)) {
                continue;
            }
            if (mode == "reparent" && e.contains("parentId") && e["parentId"].is_string() &&
                e["parentId"].get<std::string>() == targetId) {
                if (grandparent.has_value()) {
                    e["parentId"] = *grandparent;
                } else {
                    e.erase("parentId");
                }
            }
            kept.push_back(std::move(e));
        }
        entities = std::move(kept);
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "duplicate_entity") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string()) {
            res.error = OpError{"invalid_argument", "duplicate_entity requires string 'entity_id'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entities = doc["scenes"][loc->sceneIdx]["entities"];
        const Ordered rootEntity = entities[loc->entityIdx];
        const std::string rootOrigId = rootEntity.value("id", std::string{});
        std::string newId;
        bool minted = false;
        if (op.contains("new_id") && op["new_id"].is_string() && !op["new_id"].get<std::string>().empty()) {
            newId = op["new_id"].get<std::string>();
        } else {
            newId = mintDeterministicId(idSeed, batchOpIndex, 0U);
            minted = true;
        }
        if (op.contains("offset")) {
            if (!op["offset"].is_object() || !validateFiniteVecObj(op["offset"], true, res.error, "offset")) {
                return res;
            }
        }

        std::unordered_set<std::string> subtreeIds;
        subtreeIds.insert(rootOrigId);
        bool grew = true;
        while (grew) {
            grew = false;
            for (const auto& e : entities) {
                if (e.is_object() && e.contains("parentId") && e["parentId"].is_string() &&
                    subtreeIds.contains(e["parentId"].get<std::string>())) {
                    const std::string eid = e.value("id", std::string{});
                    if (!eid.empty() && subtreeIds.insert(eid).second) {
                        grew = true;
                    }
                }
            }
        }

        std::unordered_set<std::string> existingIdSet;
        for (const auto& existing : collectEntityIds(entities)) {
            existingIdSet.insert(existing);
        }
        std::unordered_map<std::string, std::string> idMapping;
        std::unordered_set<std::string> generatedSet;
        std::vector<Ordered> clones;
        for (const auto& e : entities) {
            const std::string eid = e.value("id", std::string{});
            if (!subtreeIds.contains(eid)) {
                continue;
            }
            const std::string mapped = (eid == rootOrigId) ? newId : (newId + "/" + eid);
            if (existingIdSet.contains(mapped) || !generatedSet.insert(mapped).second) {
                res.error = OpError{"duplicate_id", "Entity already exists: " + mapped};
                return res;
            }
            idMapping[eid] = mapped;
            clones.push_back(e);
        }

        for (auto& clone : clones) {
            const std::string origId = clone.value("id", std::string{});
            clone["id"] = idMapping[origId];
            remapInternalEntityRefs(clone, idMapping);
            if (origId == rootOrigId && op.contains("offset")) {
                applyOffsetToEntity(clone, op["offset"]);
            }
        }

        if (clones.size() == 1U) {
            entities.insert(entities.begin() + static_cast<std::ptrdiff_t>(loc->entityIdx + 1U), std::move(clones[0]));
        } else {
            for (auto& clone : clones) {
                entities.push_back(std::move(clone));
            }
        }
        if (minted) {
            res.idMap["entity"] = newId;
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "move_entity") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string() || !op.contains("to_index")) {
            res.error = OpError{"invalid_argument", "move_entity requires 'entity_id' and 'to_index'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entities = doc["scenes"][loc->sceneIdx]["entities"];
        std::size_t toIdx = 0;
        if (!isNonNegativeIntJson(op["to_index"], toIdx) || toIdx >= entities.size()) {
            res.error = OpError{"invalid_argument", "move_entity to_index out of bounds"};
            return res;
        }
        if (toIdx == loc->entityIdx) {
            res.ok = true;
            res.changed = false;
            return res;
        }
        Ordered moved = entities[loc->entityIdx];
        entities.erase(entities.begin() + static_cast<std::ptrdiff_t>(loc->entityIdx));
        entities.insert(entities.begin() + static_cast<std::ptrdiff_t>(toIdx), std::move(moved));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "add_behavior") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string() ||
            !op.contains("behavior") || !op["behavior"].is_object()) {
            res.error = OpError{"invalid_argument", "add_behavior requires 'entity_id' and object 'behavior'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entity = doc["scenes"][loc->sceneIdx]["entities"][loc->entityIdx];
        if (!entity.contains("behaviors") || !entity["behaviors"].is_array()) {
            entity["behaviors"] = Ordered::array();
        }
        Ordered& behaviors = entity["behaviors"];
        std::size_t idx = behaviors.size();
        if (op.contains("index")) {
            if (!isNonNegativeIntJson(op["index"], idx) || idx > behaviors.size()) {
                res.error = OpError{"invalid_argument", "add_behavior index out of bounds"};
                return res;
            }
        }
        behaviors.insert(behaviors.begin() + static_cast<std::ptrdiff_t>(idx), op["behavior"]);
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "update_behavior") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string() ||
            !op.contains("index") || !op.contains("behavior") || !op["behavior"].is_object()) {
            res.error = OpError{"invalid_argument", "update_behavior requires 'entity_id', 'index', and object 'behavior'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entity = doc["scenes"][loc->sceneIdx]["entities"][loc->entityIdx];
        if (!entity.contains("behaviors") || !entity["behaviors"].is_array()) {
            res.error = OpError{"invalid_argument", "Entity has no behaviors"};
            return res;
        }
        std::size_t idx = 0;
        if (!isNonNegativeIntJson(op["index"], idx) || idx >= entity["behaviors"].size()) {
            res.error = OpError{"invalid_argument", "update_behavior index out of bounds"};
            return res;
        }
        Ordered& b = entity["behaviors"][idx];
        const Ordered before = b;
        b = deepMergeObjects(b, op["behavior"]);
        res.ok = true;
        res.changed = (b != before);
        return res;
    }

    if (opName == "remove_behavior") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string() || !op.contains("index")) {
            res.error = OpError{"invalid_argument", "remove_behavior requires 'entity_id' and 'index'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entity = doc["scenes"][loc->sceneIdx]["entities"][loc->entityIdx];
        if (!entity.contains("behaviors") || !entity["behaviors"].is_array()) {
            res.error = OpError{"invalid_argument", "Entity has no behaviors"};
            return res;
        }
        std::size_t idx = 0;
        if (!isNonNegativeIntJson(op["index"], idx) || idx >= entity["behaviors"].size()) {
            res.error = OpError{"invalid_argument", "remove_behavior index out of bounds"};
            return res;
        }
        entity["behaviors"].erase(entity["behaviors"].begin() + static_cast<std::ptrdiff_t>(idx));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "move_behavior") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string() ||
            !op.contains("index") || !op.contains("to_index")) {
            res.error = OpError{"invalid_argument", "move_behavior requires 'entity_id', 'index', and 'to_index'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entity = doc["scenes"][loc->sceneIdx]["entities"][loc->entityIdx];
        if (!entity.contains("behaviors") || !entity["behaviors"].is_array()) {
            res.error = OpError{"invalid_argument", "Entity has no behaviors"};
            return res;
        }
        Ordered& behaviors = entity["behaviors"];
        std::size_t idx = 0;
        std::size_t toIdx = 0;
        if (!isNonNegativeIntJson(op["index"], idx) || idx >= behaviors.size() ||
            !isNonNegativeIntJson(op["to_index"], toIdx) || toIdx >= behaviors.size()) {
            res.error = OpError{"invalid_argument", "move_behavior index out of bounds"};
            return res;
        }
        if (idx == toIdx) {
            res.ok = true;
            res.changed = false;
            return res;
        }
        Ordered moved = behaviors[idx];
        behaviors.erase(behaviors.begin() + static_cast<std::ptrdiff_t>(idx));
        behaviors.insert(behaviors.begin() + static_cast<std::ptrdiff_t>(toIdx), std::move(moved));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "set_script") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string() ||
            !op.contains("index") || !op.contains("source") || !op["source"].is_string()) {
            res.error = OpError{"invalid_argument", "set_script requires 'entity_id', 'index', and string 'source'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entity = doc["scenes"][loc->sceneIdx]["entities"][loc->entityIdx];
        std::size_t idx = 0;
        if (!entity.contains("behaviors") || !entity["behaviors"].is_array() ||
            !isNonNegativeIntJson(op["index"], idx) || idx >= entity["behaviors"].size()) {
            res.error = OpError{"invalid_argument", "set_script index out of bounds"};
            return res;
        }
        Ordered& behavior = entity["behaviors"][idx];
        if (behavior.value("kind", std::string{}) != "script") {
            res.error = OpError{"invalid_argument", "Target behavior is not a script"};
            return res;
        }
        const Ordered before = behavior;
        behavior["source"] = op["source"];
        if (op.contains("max_commands") && op["max_commands"].is_number_integer()) {
            behavior["maxCommands"] = op["max_commands"];
        }
        if (op.contains("max_tick_ms") && op["max_tick_ms"].is_number_integer()) {
            behavior["maxTickMs"] = op["max_tick_ms"];
        }
        res.ok = true;
        res.changed = (behavior != before);
        return res;
    }

    if (opName == "set_script_params") {
        if (!op.contains("entity_id") || !op["entity_id"].is_string() || !op.contains("index")) {
            res.error = OpError{"invalid_argument", "set_script_params requires 'entity_id' and 'index'"};
            return res;
        }
        const auto loc = findEntityLocation(doc, op["entity_id"].get<std::string>(), optionalSceneId(op), res.error);
        if (!loc.has_value()) {
            return res;
        }
        Ordered& entity = doc["scenes"][loc->sceneIdx]["entities"][loc->entityIdx];
        std::size_t idx = 0;
        if (!entity.contains("behaviors") || !entity["behaviors"].is_array() ||
            !isNonNegativeIntJson(op["index"], idx) || idx >= entity["behaviors"].size()) {
            res.error = OpError{"invalid_argument", "set_script_params index out of bounds"};
            return res;
        }
        Ordered& behavior = entity["behaviors"][idx];
        if (behavior.value("kind", std::string{}) != "script") {
            res.error = OpError{"invalid_argument", "Target behavior is not a script"};
            return res;
        }
        const Ordered before = behavior;
        const bool hasParamsEdit = op.contains("params");
        const bool hasValuesEdit = op.contains("values");
        if (hasParamsEdit && !op["params"].is_null() && !op["params"].is_object()) {
            res.error = OpError{"invalid_argument", "set_script_params params must be an object or null"};
            return res;
        }
        if (hasValuesEdit && !op["values"].is_object()) {
            res.error = OpError{"invalid_argument", "set_script_params values must be an object"};
            return res;
        }

        const bool hadPrevParams = behavior.contains("params") && behavior["params"].is_object();
        const Ordered prevParams = hadPrevParams ? behavior["params"] : Ordered(nullptr);
        const bool hadPrevValues = behavior.contains("values") && behavior["values"].is_object();
        const Ordered prevValues = hadPrevValues ? behavior["values"] : Ordered::object();

        bool nextHasParams = hadPrevParams;
        Ordered nextParams = prevParams;
        if (hasParamsEdit) {
            if (op["params"].is_null()) {
                nextHasParams = false;
                nextParams = nullptr;
            } else {
                nextHasParams = true;
                nextParams = op["params"];
            }
        }

        Ordered nextValues = Ordered::object();
        if (!nextHasParams) {
            if (hasValuesEdit) {
                for (const auto& [k, v] : op["values"].items()) {
                    if (!v.is_null()) {
                        nextValues[k] = v;
                    }
                }
            }
        } else {
            for (const auto& [k, v] : prevValues.items()) {
                if (nextParams.contains(k)) {
                    nextValues[k] = v;
                }
            }
            if (hasValuesEdit) {
                for (const auto& [k, v] : op["values"].items()) {
                    if (v.is_null()) {
                        nextValues.erase(k);
                    } else if (nextParams.contains(k)) {
                        nextValues[k] = v;
                    }
                }
            }
        }

        if (nextHasParams) {
            behavior["params"] = std::move(nextParams);
        } else {
            behavior.erase("params");
        }
        if (!nextValues.empty()) {
            behavior["values"] = std::move(nextValues);
        } else {
            behavior.erase("values");
        }
        res.ok = true;
        res.changed = (behavior != before);
        return res;
    }

    if (opName == "set_lighting") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() || !op.contains("lighting")) {
            res.error = OpError{"invalid_argument", "set_lighting requires 'scene_id' and 'lighting'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered& scene = doc["scenes"][*sIdx];
        const bool had = scene.contains("lighting");
        const Ordered prev = had ? scene["lighting"] : Ordered(nullptr);
        if (op["lighting"].is_null()) {
            scene.erase("lighting");
            res.ok = true;
            res.changed = had;
            return res;
        }
        if (!op["lighting"].is_object()) {
            res.error = OpError{"invalid_argument", "lighting must be an object or null"};
            return res;
        }
        scene["lighting"] = op["lighting"];
        res.ok = true;
        res.changed = (!had || prev != scene["lighting"]);
        return res;
    }

    if (opName == "add_light") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() ||
            !op.contains("light") || !op["light"].is_object()) {
            res.error = OpError{"invalid_argument", "add_light requires 'scene_id' and object 'light'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered* lights = lightsArrayOf(doc["scenes"][*sIdx], res.error);
        if (lights == nullptr) {
            return res;
        }
        std::size_t idx = lights->size();
        if (op.contains("index")) {
            if (!isNonNegativeIntJson(op["index"], idx) || idx > lights->size()) {
                res.error = OpError{"invalid_argument", "add_light index out of bounds"};
                return res;
            }
        }
        lights->insert(lights->begin() + static_cast<std::ptrdiff_t>(idx), op["light"]);
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "update_light") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() ||
            !op.contains("index") || !op.contains("set") || !op["set"].is_object()) {
            res.error = OpError{"invalid_argument", "update_light requires 'scene_id', 'index', and object 'set'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered* lights = lightsArrayOf(doc["scenes"][*sIdx], res.error);
        if (lights == nullptr) {
            return res;
        }
        std::size_t idx = 0;
        if (!isNonNegativeIntJson(op["index"], idx) || idx >= lights->size()) {
            res.error = OpError{"invalid_argument", "update_light index out of bounds"};
            return res;
        }
        const Ordered before = (*lights)[idx];
        (*lights)[idx] = deepMergeObjects((*lights)[idx], op["set"]);
        res.ok = true;
        res.changed = ((*lights)[idx] != before);
        return res;
    }

    if (opName == "remove_light") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() || !op.contains("index")) {
            res.error = OpError{"invalid_argument", "remove_light requires 'scene_id' and 'index'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered* lights = lightsArrayOf(doc["scenes"][*sIdx], res.error);
        if (lights == nullptr) {
            return res;
        }
        std::size_t idx = 0;
        if (!isNonNegativeIntJson(op["index"], idx) || idx >= lights->size()) {
            res.error = OpError{"invalid_argument", "remove_light index out of bounds"};
            return res;
        }
        lights->erase(lights->begin() + static_cast<std::ptrdiff_t>(idx));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "add_background") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() ||
            !op.contains("background") || !op["background"].is_object() ||
            !op["background"].contains("id") || !op["background"]["id"].is_string() ||
            op["background"]["id"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "add_background requires 'scene_id' and background object with 'id'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered& scene = doc["scenes"][*sIdx];
        if (!scene.contains("backgrounds") || !scene["backgrounds"].is_array()) {
            scene["backgrounds"] = Ordered::array();
        }
        Ordered& bgs = scene["backgrounds"];
        const std::string bgId = op["background"]["id"].get<std::string>();
        for (const auto& bg : bgs) {
            if (bg.is_object() && bg.value("id", std::string{}) == bgId) {
                res.error = OpError{"duplicate_id", "Background already exists: " + bgId};
                return res;
            }
        }
        std::size_t idx = bgs.size();
        if (op.contains("index")) {
            if (!isNonNegativeIntJson(op["index"], idx) || idx > bgs.size()) {
                res.error = OpError{"invalid_argument", "add_background index out of bounds"};
                return res;
            }
        }
        bgs.insert(bgs.begin() + static_cast<std::ptrdiff_t>(idx), op["background"]);
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "update_background") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() ||
            !op.contains("id") || !op["id"].is_string() ||
            !op.contains("set") || !op["set"].is_object()) {
            res.error = OpError{"invalid_argument", "update_background requires 'scene_id', 'id', and object 'set'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered& scene = doc["scenes"][*sIdx];
        if (!scene.contains("backgrounds") || !scene["backgrounds"].is_array()) {
            res.error = OpError{"not_found", "Background not found: " + op["id"].get<std::string>()};
            return res;
        }
        Ordered& bgs = scene["backgrounds"];
        const std::string targetId = op["id"].get<std::string>();
        for (auto& bg : bgs) {
            if (bg.is_object() && bg.value("id", std::string{}) == targetId) {
                const Ordered before = bg;
                bg = deepMergeObjects(bg, op["set"]);
                res.ok = true;
                res.changed = (bg != before);
                return res;
            }
        }
        res.error = OpError{"not_found", "Background not found: " + targetId};
        return res;
    }

    if (opName == "remove_background") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() ||
            !op.contains("id") || !op["id"].is_string()) {
            res.error = OpError{"invalid_argument", "remove_background requires 'scene_id' and 'id'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered& scene = doc["scenes"][*sIdx];
        if (!scene.contains("backgrounds") || !scene["backgrounds"].is_array()) {
            res.error = OpError{"not_found", "Background not found"};
            return res;
        }
        Ordered& bgs = scene["backgrounds"];
        const std::string targetId = op["id"].get<std::string>();
        for (std::size_t i = 0; i < bgs.size(); ++i) {
            if (bgs[i].is_object() && bgs[i].value("id", std::string{}) == targetId) {
                bgs.erase(bgs.begin() + static_cast<std::ptrdiff_t>(i));
                res.ok = true;
                res.changed = true;
                return res;
            }
        }
        res.error = OpError{"not_found", "Background not found: " + targetId};
        return res;
    }

    if (opName == "move_background") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() ||
            !op.contains("id") || !op["id"].is_string() || !op.contains("to_index")) {
            res.error = OpError{"invalid_argument", "move_background requires 'scene_id', 'id', and 'to_index'"};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered& scene = doc["scenes"][*sIdx];
        if (!scene.contains("backgrounds") || !scene["backgrounds"].is_array()) {
            res.error = OpError{"not_found", "Background not found"};
            return res;
        }
        Ordered& bgs = scene["backgrounds"];
        const std::string targetId = op["id"].get<std::string>();
        std::optional<std::size_t> bgIdx;
        for (std::size_t i = 0; i < bgs.size(); ++i) {
            if (bgs[i].is_object() && bgs[i].value("id", std::string{}) == targetId) {
                bgIdx = i;
                break;
            }
        }
        if (!bgIdx.has_value()) {
            res.error = OpError{"not_found", "Background not found: " + targetId};
            return res;
        }
        std::size_t toIdx = 0;
        if (!isNonNegativeIntJson(op["to_index"], toIdx) || toIdx >= bgs.size()) {
            res.error = OpError{"invalid_argument", "move_background to_index out of bounds"};
            return res;
        }
        if (*bgIdx == toIdx) {
            res.ok = true;
            res.changed = false;
            return res;
        }
        Ordered moved = bgs[*bgIdx];
        bgs.erase(bgs.begin() + static_cast<std::ptrdiff_t>(*bgIdx));
        bgs.insert(bgs.begin() + static_cast<std::ptrdiff_t>(toIdx), std::move(moved));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "set_effects") {
        if (!op.contains("effects")) {
            res.error = OpError{"invalid_argument", "set_effects requires 'effects' (array or null)"};
            return res;
        }
        const Ordered before = doc;
        if (op["effects"].is_null()) {
            doc.erase("renderEffects");
        } else if (op["effects"].is_array() && op["effects"].size() <= 8U) {
            doc["renderEffects"] = op["effects"];
        } else {
            res.error = OpError{"invalid_argument", "effects must be null or array of at most 8 objects"};
            return res;
        }
        if (op.contains("hud_effect_order")) {
            if (op["hud_effect_order"].is_null()) {
                doc.erase("hudEffectOrder");
            } else if (op["hud_effect_order"].is_string()) {
                doc["hudEffectOrder"] = op["hud_effect_order"];
            }
        }
        res.ok = true;
        res.changed = (doc != before);
        return res;
    }

    if (opName == "set_game") {
        for (const auto& [k, v] : op.items()) {
            if (k != "op" && k != "entry_scene_id" && k != "pixels_per_unit" &&
                k != "input_actions" && k != "input_axes" && k != "input_bindings" &&
                k != "collision_layers" && k != "collision_matrix" &&
                k != "physics_materials" && k != "materials" && k != "presentation") {
                res.error = OpError{"invalid_argument", "Unsupported set_game field: " + k};
                return res;
            }
        }
        const Ordered before = doc;
        if (op.contains("entry_scene_id")) {
            if (!op["entry_scene_id"].is_string() || op["entry_scene_id"].get<std::string>().empty()) {
                res.error = OpError{"invalid_argument", "entry_scene_id must be a non-empty string"};
                return res;
            }
            const auto sIdx = findSceneIndex(doc, op["entry_scene_id"].get<std::string>(), res.error);
            if (!sIdx.has_value()) {
                return res;
            }
            doc["entrySceneId"] = doc["scenes"][*sIdx]["id"];
        }
        if (op.contains("pixels_per_unit")) {
            if (!isFiniteJsonNumber(op["pixels_per_unit"]) || op["pixels_per_unit"].get<double>() <= 0.0) {
                res.error = OpError{"invalid_argument", "pixels_per_unit must be a positive finite number"};
                return res;
            }
            doc["pixelsPerUnit"] = op["pixels_per_unit"];
        }
        if (op.contains("input_actions")) {
            if (!op["input_actions"].is_object()) {
                res.error = OpError{"invalid_argument", "input_actions must be an object"};
                return res;
            }
            doc["inputActions"] = op["input_actions"];
        }
        if (op.contains("input_axes")) {
            if (!op["input_axes"].is_array() && !op["input_axes"].is_object()) {
                res.error = OpError{"invalid_argument", "input_axes must be an array or object"};
                return res;
            }
            doc["inputAxes"] = op["input_axes"];
        }
        if (op.contains("input_bindings")) {
            if (op["input_bindings"].is_null()) {
                doc.erase("inputBindings");
            } else if (op["input_bindings"].is_object()) {
                doc["inputBindings"] = op["input_bindings"];
            } else {
                res.error = OpError{"invalid_argument", "input_bindings must be an object or null"};
                return res;
            }
        }
        if (op.contains("collision_layers")) {
            if (op["collision_layers"].is_null()) {
                doc.erase("collisionLayers");
            } else {
                doc["collisionLayers"] = op["collision_layers"];
            }
        }
        if (op.contains("collision_matrix")) {
            if (op["collision_matrix"].is_null()) {
                doc.erase("collisionMatrix");
            } else if (op["collision_matrix"].is_object()) {
                doc["collisionMatrix"] = op["collision_matrix"];
            } else {
                res.error = OpError{"invalid_argument", "collision_matrix must be an object or null"};
                return res;
            }
        }
        if (op.contains("physics_materials")) {
            if (op["physics_materials"].is_null()) {
                doc.erase("physicsMaterials");
            } else if (op["physics_materials"].is_object()) {
                doc["physicsMaterials"] = op["physics_materials"];
            } else {
                res.error = OpError{"invalid_argument", "physics_materials must be an object or null"};
                return res;
            }
        }
        if (op.contains("materials")) {
            if (op["materials"].is_null()) {
                doc.erase("materials");
            } else if (op["materials"].is_object()) {
                doc["materials"] = op["materials"];
            } else {
                res.error = OpError{"invalid_argument", "materials must be an object or null"};
                return res;
            }
        }
        if (op.contains("presentation")) {
            if (!op["presentation"].is_object()) {
                res.error = OpError{"invalid_argument", "presentation must be an object"};
                return res;
            }
            const Ordered base = (doc.contains("presentation") && doc["presentation"].is_object())
                                     ? doc["presentation"]
                                     : Ordered::object();
            doc["presentation"] = deepMergeObjects(base, op["presentation"]);
        }
        res.ok = true;
        res.changed = (doc != before);
        return res;
    }

    if (opName == "set_audio") {
        if (!op.contains("mixer")) {
            res.error = OpError{"invalid_argument", "set_audio requires 'mixer' (object or null)"};
            return res;
        }
        const Ordered before = doc;
        if (op["mixer"].is_null()) {
            doc.erase("audio");
        } else if (op["mixer"].is_object()) {
            if (!doc.contains("audio") || !doc["audio"].is_object()) {
                doc["audio"] = Ordered::object();
            }
            doc["audio"]["mixer"] = op["mixer"];
        } else {
            res.error = OpError{"invalid_argument", "mixer must be object or null"};
            return res;
        }
        res.ok = true;
        res.changed = (doc != before);
        return res;
    }

    if (opName == "set_ui") {
        if (!op.contains("ui")) {
            res.error = OpError{"invalid_argument", "set_ui requires 'ui' (object or null)"};
            return res;
        }
        Ordered* target = &doc;
        if (const auto sId = optionalSceneId(op)) {
            const auto sIdx = findSceneIndex(doc, *sId, res.error);
            if (!sIdx.has_value()) {
                return res;
            }
            target = &doc["scenes"][*sIdx];
        }
        const Ordered before = *target;
        if (op["ui"].is_null()) {
            target->erase("ui");
        } else if (op["ui"].is_object()) {
            (*target)["ui"] = op["ui"];
        } else {
            res.error = OpError{"invalid_argument", "ui must be object or null"};
            return res;
        }
        res.ok = true;
        res.changed = (*target != before);
        return res;
    }

    if (opName == "bind_asset") {
        if (!op.contains("slot") || !op["slot"].is_string() || op["slot"].get<std::string>().empty() ||
            !op.contains("binding") || !op["binding"].is_object()) {
            res.error = OpError{"invalid_argument", "bind_asset requires non-empty string 'slot' and object 'binding'"};
            return res;
        }
        const std::string slot = op["slot"].get<std::string>();
        if (isReservedJsKey(slot)) {
            res.error = OpError{"invalid_argument", "Asset slot is reserved: " + slot};
            return res;
        }
        const Ordered before = doc["assets"];
        doc["assets"][slot] = op["binding"];
        res.ok = true;
        res.changed = (doc["assets"] != before);
        return res;
    }

    if (opName == "unbind_asset") {
        if (!op.contains("slot") || !op["slot"].is_string() || op["slot"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "unbind_asset requires non-empty string 'slot'"};
            return res;
        }
        const std::string slot = op["slot"].get<std::string>();
        if (!doc["assets"].contains(slot)) {
            res.error = OpError{"not_found", "Asset slot not found: " + slot};
            return res;
        }
        std::string consumer;
        if (documentReferencesAsset(doc, slot, consumer)) {
            res.error = OpError{"conflict", "Asset slot " + slot + " is still referenced by " + consumer};
            return res;
        }
        doc["assets"].erase(slot);
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "set_prefab") {
        if (!op.contains("prefab_id") || !op["prefab_id"].is_string() || op["prefab_id"].get<std::string>().empty() ||
            !op.contains("prefab") || !op["prefab"].is_object()) {
            res.error = OpError{"invalid_argument", "set_prefab requires non-empty 'prefab_id' and object 'prefab'"};
            return res;
        }
        const std::string pid = op["prefab_id"].get<std::string>();
        if (isReservedJsKey(pid)) {
            res.error = OpError{"invalid_argument", "Prefab ID is reserved: " + pid};
            return res;
        }
        if (!doc.contains("prefabs") || !doc["prefabs"].is_object()) {
            doc["prefabs"] = Ordered::object();
        }
        const Ordered before = doc["prefabs"];
        doc["prefabs"][pid] = op["prefab"];
        res.ok = true;
        res.changed = (doc["prefabs"] != before);
        return res;
    }

    if (opName == "remove_prefab") {
        if (!op.contains("prefab_id") || !op["prefab_id"].is_string()) {
            res.error = OpError{"invalid_argument", "remove_prefab requires string 'prefab_id'"};
            return res;
        }
        const std::string pid = op["prefab_id"].get<std::string>();
        if (!doc.contains("prefabs") || !doc["prefabs"].is_object() || !doc["prefabs"].contains(pid)) {
            res.error = OpError{"not_found", "Prefab not found: " + pid};
            return res;
        }
        doc["prefabs"].erase(pid);
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "instantiate_prefab") {
        if (!op.contains("scene_id") || !op["scene_id"].is_string() ||
            !op.contains("prefab_id") || !op["prefab_id"].is_string()) {
            res.error = OpError{"invalid_argument", "instantiate_prefab requires 'scene_id' and 'prefab_id'"};
            return res;
        }
        const std::string pid = op["prefab_id"].get<std::string>();
        if (!doc.contains("prefabs") || !doc["prefabs"].is_object() || !doc["prefabs"].contains(pid)) {
            res.error = OpError{"not_found", "Prefab not found: " + pid};
            return res;
        }
        const auto sIdx = findSceneIndex(doc, op["scene_id"].get<std::string>(), res.error);
        if (!sIdx.has_value()) {
            return res;
        }
        Ordered& scene = doc["scenes"][*sIdx];
        if (!scene.contains("entities") || !scene["entities"].is_array()) {
            scene["entities"] = Ordered::array();
        }
        std::string instanceId;
        bool minted = false;
        if (op.contains("instance_id") && op["instance_id"].is_string() && !op["instance_id"].get<std::string>().empty()) {
            instanceId = op["instance_id"].get<std::string>();
        } else {
            instanceId = mintDeterministicId(idSeed, batchOpIndex, 0U);
            minted = true;
        }
        const Ordered& prefab = doc["prefabs"][pid];
        if (!prefab.is_object()) {
            res.error = OpError{"invalid_state", "Prefab must be an object: " + pid};
            return res;
        }
        std::unordered_set<std::string> existingIdSet;
        for (const auto& existing : collectEntityIds(scene["entities"])) {
            existingIdSet.insert(existing);
        }

        if (prefab.contains("rootId") && prefab["rootId"].is_string() &&
            prefab.contains("entities") && prefab["entities"].is_array()) {
            const std::string rootDefId = prefab["rootId"].get<std::string>();
            std::unordered_map<std::string, std::string> idMapping;
            std::unordered_set<std::string> generatedSet;
            for (const auto& def : prefab["entities"]) {
                if (!def.is_object() || !def.contains("id") || !def["id"].is_string() ||
                    def["id"].get<std::string>().empty()) {
                    res.error = OpError{"invalid_state", "Prefab entity missing valid id"};
                    return res;
                }
                const std::string defId = def["id"].get<std::string>();
                const std::string mapped = (defId == rootDefId) ? instanceId : (instanceId + "/" + defId);
                if (existingIdSet.contains(mapped) || !generatedSet.insert(mapped).second) {
                    res.error = OpError{"duplicate_id", "Entity already exists: " + mapped};
                    return res;
                }
                idMapping[defId] = mapped;
            }
            if (!idMapping.contains(rootDefId)) {
                res.error = OpError{"invalid_state", "Prefab rootId not found in prefab entities: " + rootDefId};
                return res;
            }
            Ordered instantiated = Ordered::array();
            for (const auto& def : prefab["entities"]) {
                Ordered entity = def;
                const std::string defId = def["id"].get<std::string>();
                entity["id"] = idMapping[defId];
                remapInternalEntityRefs(entity, idMapping);
                if (defId == rootDefId && op.contains("transform") && op["transform"].is_object()) {
                    if (entity.contains("transform3d") && entity["transform3d"].is_object()) {
                        entity["transform3d"] = deepMergeObjects(entity["transform3d"], op["transform"]);
                    } else if (isGame3d(doc)) {
                        entity["transform3d"] = op["transform"];
                    } else {
                        const Ordered base = (entity.contains("transform2d") && entity["transform2d"].is_object())
                                                 ? entity["transform2d"]
                                                 : Ordered::object();
                        entity["transform2d"] = deepMergeObjects(base, op["transform"]);
                    }
                }
                if (!applyEntityDefaultsAndValidate(entity, isGame3d(doc), res.error)) {
                    return res;
                }
                instantiated.push_back(std::move(entity));
            }
            for (auto& entity : instantiated) {
                scene["entities"].push_back(std::move(entity));
            }
            if (minted) {
                res.idMap["instance"] = instanceId;
            }
            res.ok = true;
            res.changed = true;
            return res;
        }

        if (existingIdSet.contains(instanceId)) {
            res.error = OpError{"duplicate_id", "Entity already exists: " + instanceId};
            return res;
        }
        Ordered entity = prefab;
        entity["id"] = instanceId;
        entity["prefabId"] = pid;
        if (op.contains("transform") && op["transform"].is_object()) {
            if (entity.contains("transform3d") && entity["transform3d"].is_object()) {
                entity["transform3d"] = deepMergeObjects(entity["transform3d"], op["transform"]);
            } else {
                const Ordered base = (entity.contains("transform2d") && entity["transform2d"].is_object())
                                         ? entity["transform2d"]
                                         : Ordered::object();
                entity["transform2d"] = deepMergeObjects(base, op["transform"]);
            }
        }
        if (!applyEntityDefaultsAndValidate(entity, isGame3d(doc), res.error)) {
            return res;
        }
        scene["entities"].push_back(std::move(entity));
        if (minted) {
            res.idMap["instance"] = instanceId;
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "set_performance") {
        if (!op.contains("performance")) {
            res.error = OpError{"invalid_argument", "set_performance requires 'performance' (object or null)"};
            return res;
        }
        const bool had = doc.contains("performance");
        const Ordered prev = had ? doc["performance"] : Ordered(nullptr);
        if (op["performance"].is_null()) {
            doc.erase("performance");
            res.ok = true;
            res.changed = had;
            return res;
        }
        if (!op["performance"].is_object()) {
            res.error = OpError{"invalid_argument", "performance must be object or null"};
            return res;
        }
        doc["performance"] = op["performance"];
        res.ok = true;
        res.changed = (!had || prev != doc["performance"]);
        return res;
    }

    res.error = OpError{"unknown_op", "Unsupported game op: " + opName};
    return res;
}

Ordered computeGameDelta(const Ordered& before, const Ordered& after, bool /*wrapped*/) {
    Ordered delta = Ordered::object();
    delta["kind"] = "game";

    const Ordered emptyArr = Ordered::array();
    const Ordered& bScenes = (before.contains("scenes") && before["scenes"].is_array()) ? before["scenes"] : emptyArr;
    const Ordered& aScenes = (after.contains("scenes") && after["scenes"].is_array()) ? after["scenes"] : emptyArr;

    if (bScenes != aScenes) {
        std::unordered_map<std::string, const Ordered*> bSMap;
        std::vector<std::string> bOrder;
        for (const auto& s : bScenes) {
            const std::string id = s.value("id", std::string{});
            bSMap[id] = &s;
            bOrder.push_back(id);
        }
        std::unordered_set<std::string> aIds;
        std::vector<std::string> aOrder;
        Ordered removed = Ordered::array();
        Ordered upserted = Ordered::array();
        for (const auto& s : aScenes) {
            const std::string id = s.value("id", std::string{});
            aIds.insert(id);
            aOrder.push_back(id);
            auto it = bSMap.find(id);
            if (it == bSMap.end() || *(it->second) != s) {
                upserted.push_back(s);
            }
        }
        for (const auto& id : bOrder) {
            if (!aIds.contains(id)) {
                removed.push_back(id);
            }
        }
        Ordered scenesDelta = Ordered::object();
        if (!removed.empty()) {
            scenesDelta["removed"] = std::move(removed);
        }
        if (!upserted.empty()) {
            scenesDelta["upserted"] = std::move(upserted);
        }
        if (bOrder != aOrder) {
            Ordered ord = Ordered::array();
            for (const auto& id : aOrder) {
                ord.push_back(id);
            }
            scenesDelta["order"] = std::move(ord);
        }
        delta["scenes"] = std::move(scenesDelta);
    }

    const Ordered emptyObj = Ordered::object();
    const Ordered& bAssets = (before.contains("assets") && before["assets"].is_object()) ? before["assets"] : emptyObj;
    const Ordered& aAssets = (after.contains("assets") && after["assets"].is_object()) ? after["assets"] : emptyObj;
    if (bAssets != aAssets) {
        Ordered removed = Ordered::array();
        Ordered upserted = Ordered::object();
        for (const auto& [k, v] : bAssets.items()) {
            if (!aAssets.contains(k)) {
                removed.push_back(k);
            }
        }
        for (const auto& [k, v] : aAssets.items()) {
            if (!bAssets.contains(k) || bAssets[k] != v) {
                upserted[k] = v;
            }
        }
        Ordered assetsDelta = Ordered::object();
        if (!removed.empty()) {
            assetsDelta["removed"] = std::move(removed);
        }
        if (!upserted.empty()) {
            assetsDelta["upserted"] = std::move(upserted);
        }
        delta["assets"] = std::move(assetsDelta);
    }

    Ordered metaSet = Ordered::object();
    Ordered metaUnset = Ordered::array();
    for (const auto& [k, v] : after.items()) {
        if (k == "scenes" || k == "assets") {
            continue;
        }
        if (!before.contains(k) || before[k] != v) {
            metaSet[k] = v;
        }
    }
    for (const auto& [k, v] : before.items()) {
        if (k == "scenes" || k == "assets") {
            continue;
        }
        if (!after.contains(k)) {
            metaUnset.push_back(k);
        }
    }
    if (!metaSet.empty() || !metaUnset.empty()) {
        Ordered meta = Ordered::object();
        meta["set"] = std::move(metaSet);
        meta["unset"] = std::move(metaUnset);
        delta["meta"] = std::move(meta);
    }

    delta["draftSha256"] = sha256Hex(savejson::stringify(after, 0));
    return delta;
}

bool applyGameDelta(Ordered& doc, bool /*wrapped*/, const Ordered& delta, OpError& err) {
    if (!delta.is_object() || delta.value("kind", std::string{}) != "game") {
        err = OpError{"invalid_delta", "Expected game delta with kind 'game'"};
        return false;
    }
    for (const auto& [k, v] : delta.items()) {
        if (k != "kind" && k != "replaced" && k != "scenes" && k != "entities" &&
            k != "assets" && k != "draftSha256" && k != "meta") {
            err = OpError{"invalid_delta", "Unsupported game delta section: " + k};
            return false;
        }
    }
    ensureGameStructure(doc);

    if (delta.contains("scenes")) {
        if (!delta["scenes"].is_object()) {
            err = OpError{"invalid_delta", "game scenes delta must be an object"};
            return false;
        }
        const Ordered& sd = delta["scenes"];
        Ordered& scenes = doc["scenes"];
        if (sd.contains("removed")) {
            if (!sd["removed"].is_array()) {
                err = OpError{"invalid_delta", "game scenes.removed must be an array"};
                return false;
            }
            std::unordered_set<std::string> rm;
            for (const auto& id : sd["removed"]) {
                if (!id.is_string()) {
                    err = OpError{"invalid_delta", "game scenes.removed entries must be strings"};
                    return false;
                }
                rm.insert(id.get<std::string>());
            }
            Ordered kept = Ordered::array();
            for (auto& s : scenes) {
                if (!rm.contains(s.value("id", std::string{}))) {
                    kept.push_back(std::move(s));
                }
            }
            scenes = std::move(kept);
        }
        if (sd.contains("upserted")) {
            if (!sd["upserted"].is_array()) {
                err = OpError{"invalid_delta", "game scenes.upserted must be an array"};
                return false;
            }
            for (const auto& u : sd["upserted"]) {
                if (!u.is_object() || !u.contains("id") || !u["id"].is_string() ||
                    u["id"].get<std::string>().empty()) {
                    err = OpError{"invalid_delta", "game scenes.upserted entries must have non-empty string 'id'"};
                    return false;
                }
                const std::string id = u["id"].get<std::string>();
                bool found = false;
                for (auto& existing : scenes) {
                    if (existing.value("id", std::string{}) == id) {
                        existing = u;
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    scenes.push_back(u);
                }
            }
        }
        if (sd.contains("order")) {
            if (!reorderArrayDeterministically(
                    scenes,
                    sd["order"],
                    [](const Ordered& s) { return s.is_object() ? s.value("id", std::string{}) : std::string{}; },
                    err,
                    "game scenes")) {
                return false;
            }
        }
    }

    if (delta.contains("entities")) {
        if (!delta["entities"].is_object()) {
            err = OpError{"invalid_delta", "game entities delta must be an object"};
            return false;
        }
        const Ordered& ed = delta["entities"];
        std::size_t sceneIdx = 0;
        if (ed.contains("sceneId")) {
            if (!ed["sceneId"].is_string() || ed["sceneId"].get<std::string>().empty()) {
                err = OpError{"invalid_delta", "game entities.sceneId must be a non-empty string"};
                return false;
            }
            const auto sIdx = findSceneIndex(doc, ed["sceneId"].get<std::string>(), err);
            if (!sIdx.has_value()) {
                return false;
            }
            sceneIdx = *sIdx;
        } else if (doc["scenes"].size() != 1U) {
            err = OpError{"invalid_delta", "game entities delta requires sceneId when multiple scenes exist"};
            return false;
        }

        Ordered& scene = doc["scenes"][sceneIdx];
        if (!scene.contains("entities") || !scene["entities"].is_array()) {
            scene["entities"] = Ordered::array();
        }
        Ordered& entities = scene["entities"];

        std::unordered_set<std::string> removed;
        if (ed.contains("removed")) {
            if (!ed["removed"].is_array()) {
                err = OpError{"invalid_delta", "game entities.removed must be an array"};
                return false;
            }
            for (const auto& id : ed["removed"]) {
                if (!id.is_string()) {
                    err = OpError{"invalid_delta", "game entities.removed entries must be strings"};
                    return false;
                }
                removed.insert(id.get<std::string>());
            }
            Ordered kept = Ordered::array();
            for (auto& e : entities) {
                if (!removed.contains(e.value("id", std::string{}))) {
                    kept.push_back(std::move(e));
                }
            }
            entities = std::move(kept);
        }

        if (ed.contains("upserted")) {
            if (!ed["upserted"].is_array()) {
                err = OpError{"invalid_delta", "game entities.upserted must be an array"};
                return false;
            }
            for (const auto& u : ed["upserted"]) {
                if (!u.is_object() || !u.contains("id") || !u["id"].is_string() ||
                    u["id"].get<std::string>().empty()) {
                    err = OpError{"invalid_delta", "game entities.upserted entries must have non-empty string 'id'"};
                    return false;
                }
                const std::string id = u["id"].get<std::string>();
                removed.erase(id);
                bool found = false;
                for (auto& existing : entities) {
                    if (existing.value("id", std::string{}) == id) {
                        existing = u;
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    entities.push_back(u);
                }
            }
        }

        if (ed.contains("order")) {
            if (!reorderArrayDeterministically(
                    entities,
                    ed["order"],
                    [](const Ordered& e) { return e.is_object() ? e.value("id", std::string{}) : std::string{}; },
                    err,
                    "game entities")) {
                return false;
            }
        }

        if (!removed.empty() && sceneReferencesRemovedEntities(entities, removed, err)) {
            return false;
        }
    }

    if (delta.contains("assets")) {
        if (!delta["assets"].is_object()) {
            err = OpError{"invalid_delta", "game assets delta must be an object"};
            return false;
        }
        const Ordered& ad = delta["assets"];
        if (ad.contains("removed")) {
            if (!ad["removed"].is_array()) {
                err = OpError{"invalid_delta", "game assets.removed must be an array"};
                return false;
            }
            for (const auto& k : ad["removed"]) {
                if (!k.is_string()) {
                    err = OpError{"invalid_delta", "game assets.removed entries must be strings"};
                    return false;
                }
                doc["assets"].erase(k.get<std::string>());
            }
        }
        if (ad.contains("upserted")) {
            if (!ad["upserted"].is_object()) {
                err = OpError{"invalid_delta", "game assets.upserted must be an object"};
                return false;
            }
            for (const auto& [k, v] : ad["upserted"].items()) {
                doc["assets"][k] = v;
            }
        }
    }

    if (delta.contains("meta") && delta["meta"].is_object()) {
        const Ordered& meta = delta["meta"];
        if (meta.contains("set") && meta["set"].is_object()) {
            for (const auto& [k, v] : meta["set"].items()) {
                doc[k] = v;
            }
        }
        if (meta.contains("unset") && meta["unset"].is_array()) {
            for (const auto& k : meta["unset"]) {
                if (k.is_string()) {
                    doc.erase(k.get<std::string>());
                }
            }
        }
    }
    if (!validateGameDocumentStructure(doc, err)) {
        err.code = "invalid_delta";
        return false;
    }
    return true;
}

} // namespace nodetool::document_cores::extras::detail
