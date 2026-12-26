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
        ensureGameStructure(nextDoc);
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
        if (entity.contains("id") && entity["id"].is_string() && !entity["id"].get<std::string>().empty()) {
            eid = entity["id"].get<std::string>();
        } else {
            eid = mintDeterministicId(idSeed, batchOpIndex, 0U);
            entity["id"] = eid;
            res.idMap["entity"] = eid;
        }
        const auto existingIds = collectEntityIds(scene["entities"]);
        for (const auto& existing : existingIds) {
            if (existing == eid) {
                res.error = OpError{"duplicate_id", "Entity already exists: " + eid};
                return res;
            }
        }
        if (!entity.contains("name")) {
            entity["name"] = "";
        }
        if (!entity.contains("behaviors") || !entity["behaviors"].is_array()) {
            entity["behaviors"] = Ordered::array();
        }
        std::size_t idx = scene["entities"].size();
        if (op.contains("index")) {
            if (!isNonNegativeIntJson(op["index"], idx) || idx > scene["entities"].size()) {
                res.error = OpError{"invalid_argument", "add_entity index out of bounds"};
                return res;
            }
        }
        scene["entities"].insert(scene["entities"].begin() + static_cast<std::ptrdiff_t>(idx), std::move(entity));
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
        Ordered merged = deepMergeObjects(entity, op["set"]);
        for (const auto& [k, v] : op["set"].items()) {
            if (v.is_null()) {
                merged.erase(k);
            }
        }
        const std::string newId = merged.value("id", oldId);
        if (newId != oldId) {
            const auto ids = collectEntityIds(entities);
            for (const auto& existing : ids) {
                if (existing == newId) {
                    res.error = OpError{"duplicate_id", "Entity already exists: " + newId};
                    return res;
                }
            }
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
        std::string newId;
        if (op.contains("new_id") && op["new_id"].is_string() && !op["new_id"].get<std::string>().empty()) {
            newId = op["new_id"].get<std::string>();
        } else {
            newId = mintDeterministicId(idSeed, batchOpIndex, 0U);
            res.idMap["entity"] = newId;
        }
        const auto ids = collectEntityIds(entities);
        for (const auto& existing : ids) {
            if (existing == newId) {
                res.error = OpError{"duplicate_id", "Entity already exists: " + newId};
                return res;
            }
        }
        Ordered copy = entities[loc->entityIdx];
        copy["id"] = newId;
        if (op.contains("offset") && op["offset"].is_object()) {
            const double dx = op["offset"].value("x", 0.0);
            const double dy = op["offset"].value("y", 0.0);
            const double dz = op["offset"].value("z", 0.0);
            if (copy.contains("transform2d") && copy["transform2d"].is_object()) {
                copy["transform2d"]["x"] = copy["transform2d"].value("x", 0.0) + dx;
                copy["transform2d"]["y"] = copy["transform2d"].value("y", 0.0) + dy;
            } else if (copy.contains("transform3d") && copy["transform3d"].is_object() &&
                       copy["transform3d"].contains("position") && copy["transform3d"]["position"].is_array() &&
                       copy["transform3d"]["position"].size() == 3U) {
                copy["transform3d"]["position"][0] = copy["transform3d"]["position"][0].get<double>() + dx;
                copy["transform3d"]["position"][1] = copy["transform3d"]["position"][1].get<double>() + dy;
                copy["transform3d"]["position"][2] = copy["transform3d"]["position"][2].get<double>() + dz;
            }
        }
        entities.insert(entities.begin() + static_cast<std::ptrdiff_t>(loc->entityIdx + 1U), std::move(copy));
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
        if (op.contains("params")) {
            if (op["params"].is_null()) {
                behavior.erase("params");
            } else if (op["params"].is_object()) {
                behavior["params"] = op["params"];
            }
        }
        if (op.contains("values") && op["values"].is_object()) {
            Ordered base = (behavior.contains("params") && behavior["params"].is_object())
                               ? behavior["params"]
                               : Ordered::object();
            for (const auto& [k, v] : op["values"].items()) {
                base[k] = v;
            }
            behavior["params"] = std::move(base);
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
            doc["inputActions"] = op["input_actions"];
        }
        if (op.contains("input_bindings")) {
            if (op["input_bindings"].is_null()) {
                doc.erase("inputBindings");
            } else {
                doc["inputBindings"] = op["input_bindings"];
            }
        }
        if (op.contains("collision_layers")) {
            if (op["collision_layers"].is_null()) {
                doc.erase("collisionLayers");
            } else {
                doc["collisionLayers"] = op["collision_layers"];
            }
        }
        // Forward-compatible extra fields (e.g. 3D presentation, physics_materials, materials).
        for (const auto& [k, v] : op.items()) {
            if (k == "op" || k == "entry_scene_id" || k == "pixels_per_unit" ||
                k == "input_actions" || k == "input_bindings" || k == "collision_layers") {
                continue;
            }
            if (v.is_null()) {
                doc.erase(k);
            } else {
                doc[k] = v;
            }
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
        if (op.contains("instance_id") && op["instance_id"].is_string() && !op["instance_id"].get<std::string>().empty()) {
            instanceId = op["instance_id"].get<std::string>();
        } else {
            instanceId = mintDeterministicId(idSeed, batchOpIndex, 0U);
            res.idMap["instance"] = instanceId;
        }
        const auto ids = collectEntityIds(scene["entities"]);
        for (const auto& existing : ids) {
            if (existing == instanceId) {
                res.error = OpError{"duplicate_id", "Entity already exists: " + instanceId};
                return res;
            }
        }
        Ordered entity = doc["prefabs"][pid];
        entity["id"] = instanceId;
        entity["prefabId"] = pid;
        if (!entity.contains("behaviors") || !entity["behaviors"].is_array()) {
            entity["behaviors"] = Ordered::array();
        }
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
        scene["entities"].push_back(std::move(entity));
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
    ensureGameStructure(doc);

    if (delta.contains("scenes") && delta["scenes"].is_object()) {
        const Ordered& sd = delta["scenes"];
        Ordered& scenes = doc["scenes"];
        if (sd.contains("removed") && sd["removed"].is_array()) {
            std::unordered_set<std::string> rm;
            for (const auto& id : sd["removed"]) {
                if (id.is_string()) {
                    rm.insert(id.get<std::string>());
                }
            }
            Ordered kept = Ordered::array();
            for (auto& s : scenes) {
                if (!rm.contains(s.value("id", std::string{}))) {
                    kept.push_back(std::move(s));
                }
            }
            scenes = std::move(kept);
        }
        if (sd.contains("upserted") && sd["upserted"].is_array()) {
            for (const auto& u : sd["upserted"]) {
                if (!u.is_object() || !u.contains("id") || !u["id"].is_string()) {
                    continue;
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
        if (sd.contains("order") && sd["order"].is_array()) {
            std::unordered_map<std::string, Ordered> byId;
            for (auto& s : scenes) {
                std::string sid = s.value("id", std::string{});
                byId[std::move(sid)] = std::move(s);
            }
            Ordered reordered = Ordered::array();
            for (const auto& idVal : sd["order"]) {
                if (!idVal.is_string()) {
                    continue;
                }
                auto it = byId.find(idVal.get<std::string>());
                if (it != byId.end()) {
                    reordered.push_back(std::move(it->second));
                    byId.erase(it);
                }
            }
            for (auto& [k, rem] : byId) {
                reordered.push_back(std::move(rem));
            }
            scenes = std::move(reordered);
        }
    }

    if (delta.contains("assets") && delta["assets"].is_object()) {
        const Ordered& ad = delta["assets"];
        if (ad.contains("removed") && ad["removed"].is_array()) {
            for (const auto& k : ad["removed"]) {
                if (k.is_string()) {
                    doc["assets"].erase(k.get<std::string>());
                }
            }
        }
        if (ad.contains("upserted") && ad["upserted"].is_object()) {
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
    return true;
}

} // namespace nodetool::document_cores::extras::detail
