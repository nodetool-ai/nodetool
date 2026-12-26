#include "extras/extras_internal.h"

#include <cctype>
#include <unordered_map>
#include <unordered_set>

namespace nodetool::document_cores::extras::detail {

namespace {

void ensureModel3dStructure(Ordered& doc) {
    if (!doc.contains("version")) {
        doc["version"] = 1;
    }
    if (!doc.contains("objects") || !doc["objects"].is_array()) {
        doc["objects"] = Ordered::array();
    }
    if (!doc.contains("selectedTarget")) {
        doc["selectedTarget"] = nullptr;
    }
}

bool validateVec3(const Ordered& v, OpError& err, std::string_view label) {
    if (!v.is_array() || v.size() != 3U) {
        err = OpError{"invalid_argument", std::string(label) + " must be a 3-element numeric tuple"};
        return false;
    }
    for (const auto& elem : v) {
        if (!isFiniteJsonNumber(elem)) {
            err = OpError{"invalid_argument", std::string(label) + " elements must be finite numbers"};
            return false;
        }
    }
    return true;
}

std::string toLowerAscii(std::string_view s) {
    std::string out;
    out.reserve(s.size());
    for (char ch : s) {
        out.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(ch))));
    }
    return out;
}

std::string objectIdOf(const Ordered& obj) {
    if (!obj.is_object()) {
        return {};
    }
    if (obj.contains("id") && obj["id"].is_string() && !obj["id"].get<std::string>().empty()) {
        return obj["id"].get<std::string>();
    }
    return obj.value("uuid", std::string{});
}

// Resolves a model3d target by exact id/uuid, exact 12-hex prefix, or
// case-insensitive object name (matching packages/model3d/src/scene.ts).
std::optional<std::size_t> resolveModel3dTarget(
    const Ordered& objects,
    std::string_view target,
    OpError& err) {
    std::vector<std::string> ids;
    ids.reserve(objects.size());
    for (const auto& obj : objects) {
        ids.push_back(objectIdOf(obj));
    }

    // 1. Exact ID or 12-hex prefix match.
    OpError idErr;
    if (const auto idx = resolveIdIndex(ids, target, idErr, "Object")) {
        return idx;
    }
    if (idErr.code == "ambiguous_id") {
        err = idErr;
        return std::nullopt;
    }

    // 2. Case-insensitive name match.
    const std::string needle = toLowerAscii(target);
    std::optional<std::size_t> nameMatch;
    for (std::size_t i = 0; i < objects.size(); ++i) {
        if (!objects[i].is_object()) {
            continue;
        }
        const std::string name = objects[i].value("name", std::string{});
        if (!name.empty() && toLowerAscii(name) == needle) {
            if (nameMatch.has_value()) {
                err = OpError{"ambiguous_id", "Object name is ambiguous: " + std::string(target)};
                return std::nullopt;
            }
            nameMatch = i;
        }
    }
    if (nameMatch.has_value()) {
        return nameMatch;
    }
    err = OpError{"not_found", "Object not found: " + std::string(target)};
    return std::nullopt;
}

} // namespace

Ordered makeDefaultModel3dDocument() {
    Ordered doc = Ordered::object();
    doc["version"] = 1;
    doc["objects"] = Ordered::array();
    doc["selectedTarget"] = nullptr;
    return doc;
}

bool initModel3dDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err) {
    if (!parsed.is_object()) {
        err = OpError{"invalid_document", "Model3d document must be a JSON object"};
        return false;
    }
    outWrapped = false;
    outDoc = parsed;
    ensureModel3dStructure(outDoc);
    return true;
}

SingleOpResult executeModel3dOp(
    Ordered& doc,
    bool /*wrapped*/,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    SingleOpResult res;
    if (!op.is_object() || !op.contains("op") || !op["op"].is_string()) {
        res.error = OpError{"invalid_op", "Model3d op must be an object with string 'op'"};
        return res;
    }
    ensureModel3dStructure(doc);
    Ordered& objects = doc["objects"];
    const std::string opName = op["op"].get<std::string>();

    if (opName == "add_object") {
        if (!op.contains("kind") || !op["kind"].is_string() || op["kind"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "add_object requires non-empty string 'kind'"};
            return res;
        }
        if (op.contains("position") && !validateVec3(op["position"], res.error, "position")) {
            return res;
        }
        if (op.contains("rotation") && !validateVec3(op["rotation"], res.error, "rotation")) {
            return res;
        }
        if (op.contains("scale") && !validateVec3(op["scale"], res.error, "scale")) {
            return res;
        }

        std::string id;
        if (op.contains("id") && op["id"].is_string() && !op["id"].get<std::string>().empty()) {
            id = op["id"].get<std::string>();
        } else {
            id = mintDeterministicId(idSeed, batchOpIndex, 0U);
            res.idMap["object"] = id;
        }
        for (const auto& existing : objects) {
            if (objectIdOf(existing) == id) {
                res.error = OpError{"duplicate_id", "Object already exists: " + id};
                return res;
            }
        }

        Ordered obj = Ordered::object();
        obj["id"] = id;
        obj["uuid"] = id;
        obj["kind"] = op["kind"];
        obj["name"] = op.contains("name") && op["name"].is_string() ? op["name"].get<std::string>() : op["kind"].get<std::string>();
        obj["visible"] = op.value("visible", true);
        obj["position"] = op.contains("position") ? op["position"] : Ordered::array({0, 0, 0});
        obj["rotation"] = op.contains("rotation") ? op["rotation"] : Ordered::array({0, 0, 0});
        obj["scale"] = op.contains("scale") ? op["scale"] : Ordered::array({1, 1, 1});
        if (op.contains("color") && op["color"].is_string()) {
            obj["color"] = op["color"];
        }
        for (const auto& [k, v] : op.items()) {
            if (k == "op" || k == "id" || k == "kind" || k == "name" || k == "visible" ||
                k == "position" || k == "rotation" || k == "scale" || k == "color") {
                continue;
            }
            obj[k] = v;
        }
        objects.push_back(std::move(obj));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "add_model") {
        if (!op.contains("model") || !op["model"].is_string() || op["model"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "add_model requires non-empty string 'model'"};
            return res;
        }
        if (op.contains("position") && !validateVec3(op["position"], res.error, "position")) {
            return res;
        }
        if (op.contains("height") && (!isFiniteJsonNumber(op["height"]) || op["height"].get<double>() <= 0.0)) {
            res.error = OpError{"invalid_argument", "add_model height must be positive finite number"};
            return res;
        }
        std::string id;
        if (op.contains("id") && op["id"].is_string() && !op["id"].get<std::string>().empty()) {
            id = op["id"].get<std::string>();
        } else {
            id = mintDeterministicId(idSeed, batchOpIndex, 0U);
            res.idMap["object"] = id;
        }
        for (const auto& existing : objects) {
            if (objectIdOf(existing) == id) {
                res.error = OpError{"duplicate_id", "Object already exists: " + id};
                return res;
            }
        }
        Ordered obj = Ordered::object();
        obj["id"] = id;
        obj["uuid"] = id;
        obj["kind"] = "model";
        obj["model"] = op["model"];
        obj["name"] = op.contains("name") && op["name"].is_string() ? op["name"].get<std::string>() : op["model"].get<std::string>();
        obj["visible"] = true;
        obj["position"] = op.contains("position") ? op["position"] : Ordered::array({0, 0, 0});
        obj["rotation"] = Ordered::array({0, 0, 0});
        obj["scale"] = Ordered::array({1, 1, 1});
        if (op.contains("height")) {
            obj["height"] = op["height"];
        }
        objects.push_back(std::move(obj));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "delete_object") {
        if (!op.contains("target") || !op["target"].is_string()) {
            res.error = OpError{"invalid_argument", "delete_object requires string 'target'"};
            return res;
        }
        const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
        if (!idx.has_value()) {
            return res;
        }
        const std::string removedId = objectIdOf(objects[*idx]);
        objects.erase(objects.begin() + static_cast<std::ptrdiff_t>(*idx));
        if (doc["selectedTarget"].is_string() && doc["selectedTarget"].get<std::string>() == removedId) {
            doc["selectedTarget"] = nullptr;
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "set_transform") {
        if (!op.contains("target") || !op["target"].is_string()) {
            res.error = OpError{"invalid_argument", "set_transform requires string 'target'"};
            return res;
        }
        if (op.contains("position") && !validateVec3(op["position"], res.error, "position")) {
            return res;
        }
        if (op.contains("rotation") && !validateVec3(op["rotation"], res.error, "rotation")) {
            return res;
        }
        if (op.contains("scale") && !validateVec3(op["scale"], res.error, "scale")) {
            return res;
        }
        const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
        if (!idx.has_value()) {
            return res;
        }
        Ordered& obj = objects[*idx];
        const Ordered before = obj;
        if (op.contains("position")) {
            obj["position"] = op["position"];
        }
        if (op.contains("rotation")) {
            obj["rotation"] = op["rotation"];
        }
        if (op.contains("scale")) {
            obj["scale"] = op["scale"];
        }
        res.ok = true;
        res.changed = (obj != before);
        return res;
    }

    if (opName == "set_visibility") {
        if (!op.contains("target") || !op["target"].is_string() ||
            !op.contains("visible") || !op["visible"].is_boolean()) {
            res.error = OpError{"invalid_argument", "set_visibility requires 'target' and boolean 'visible'"};
            return res;
        }
        const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
        if (!idx.has_value()) {
            return res;
        }
        const bool nextVis = op["visible"].get<bool>();
        const bool prevVis = objects[*idx].value("visible", true);
        objects[*idx]["visible"] = nextVis;
        res.ok = true;
        res.changed = (nextVis != prevVis);
        return res;
    }

    if (opName == "rename_object") {
        if (!op.contains("target") || !op["target"].is_string() ||
            !op.contains("name") || !op["name"].is_string() || op["name"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "rename_object requires 'target' and non-empty string 'name'"};
            return res;
        }
        const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
        if (!idx.has_value()) {
            return res;
        }
        const std::string nextName = op["name"].get<std::string>();
        const std::string prevName = objects[*idx].value("name", std::string{});
        objects[*idx]["name"] = nextName;
        res.ok = true;
        res.changed = (nextName != prevName);
        return res;
    }

    if (opName == "set_material_color") {
        if (!op.contains("target") || !op["target"].is_string() ||
            !op.contains("color") || !op["color"].is_string() || op["color"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "set_material_color requires 'target' and non-empty string 'color'"};
            return res;
        }
        const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
        if (!idx.has_value()) {
            return res;
        }
        const std::string nextColor = op["color"].get<std::string>();
        const std::string prevColor = objects[*idx].value("color", std::string{});
        objects[*idx]["color"] = nextColor;
        res.ok = true;
        res.changed = (nextColor != prevColor);
        return res;
    }

    if (opName == "select_object") {
        if (!op.contains("target")) {
            res.error = OpError{"invalid_argument", "select_object requires 'target' (string or null)"};
            return res;
        }
        Ordered nextTarget = nullptr;
        if (!op["target"].is_null()) {
            if (!op["target"].is_string()) {
                res.error = OpError{"invalid_argument", "select_object target must be string or null"};
                return res;
            }
            const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
            if (!idx.has_value()) {
                return res;
            }
            nextTarget = objectIdOf(objects[*idx]);
        }
        const Ordered prev = doc["selectedTarget"];
        doc["selectedTarget"] = nextTarget;
        res.ok = true;
        res.changed = (doc["selectedTarget"] != prev);
        return res;
    }

    if (opName == "set_figure") {
        if (!op.contains("target") || !op["target"].is_string()) {
            res.error = OpError{"invalid_argument", "set_figure requires string 'target'"};
            return res;
        }
        if (op.contains("height") && (!isFiniteJsonNumber(op["height"]) || op["height"].get<double>() <= 0.0)) {
            res.error = OpError{"invalid_argument", "set_figure height must be positive finite number"};
            return res;
        }
        const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
        if (!idx.has_value()) {
            return res;
        }
        Ordered& obj = objects[*idx];
        const Ordered before = obj;
        if (!obj.contains("figure") || !obj["figure"].is_object()) {
            obj["figure"] = Ordered::object();
        }
        for (const auto& [k, v] : op.items()) {
            if (k == "op" || k == "target") {
                continue;
            }
            obj["figure"][k] = v;
        }
        res.ok = true;
        res.changed = (obj != before);
        return res;
    }

    if (opName == "pose_figure") {
        if (!op.contains("target") || !op["target"].is_string()) {
            res.error = OpError{"invalid_argument", "pose_figure requires string 'target'"};
            return res;
        }
        const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
        if (!idx.has_value()) {
            return res;
        }
        Ordered& obj = objects[*idx];
        const Ordered before = obj;
        if (!obj.contains("figure") || !obj["figure"].is_object()) {
            obj["figure"] = Ordered::object();
        }
        if (op.value("reset", false)) {
            obj["figure"]["joints"] = Ordered::object();
        }
        if (op.contains("joints") && op["joints"].is_object()) {
            if (!obj["figure"].contains("joints") || !obj["figure"]["joints"].is_object()) {
                obj["figure"]["joints"] = Ordered::object();
            }
            for (const auto& [jk, jv] : op["joints"].items()) {
                obj["figure"]["joints"][jk] = jv;
            }
        }
        res.ok = true;
        res.changed = (obj != before);
        return res;
    }

    if (opName == "key_figure_pose") {
        if (!op.contains("target") || !op["target"].is_string()) {
            res.error = OpError{"invalid_argument", "key_figure_pose requires string 'target'"};
            return res;
        }
        if (op.contains("atMs") && (!isFiniteJsonNumber(op["atMs"]) || op["atMs"].get<double>() < 0.0)) {
            res.error = OpError{"invalid_argument", "key_figure_pose atMs must be non-negative finite number"};
            return res;
        }
        const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
        if (!idx.has_value()) {
            return res;
        }
        Ordered& obj = objects[*idx];
        const Ordered before = obj;
        if (!obj.contains("figure") || !obj["figure"].is_object()) {
            obj["figure"] = Ordered::object();
        }
        if (op.value("clear", false)) {
            obj["figure"]["keyframes"] = Ordered::array();
        } else {
            if (!obj["figure"].contains("keyframes") || !obj["figure"]["keyframes"].is_array()) {
                obj["figure"]["keyframes"] = Ordered::array();
            }
            Ordered kf = Ordered::object();
            kf["atMs"] = op.contains("atMs") ? op["atMs"] : Ordered(0);
            if (op.contains("pose") && op["pose"].is_string()) {
                kf["pose"] = op["pose"];
            }
            if (op.contains("joints") && op["joints"].is_object()) {
                kf["joints"] = op["joints"];
            }
            bool replaced = false;
            for (auto& existing : obj["figure"]["keyframes"]) {
                if (existing.is_object() && existing.contains("atMs") && existing["atMs"] == kf["atMs"]) {
                    existing = kf;
                    replaced = true;
                    break;
                }
            }
            if (!replaced) {
                obj["figure"]["keyframes"].push_back(std::move(kf));
            }
        }
        res.ok = true;
        res.changed = (obj != before);
        return res;
    }

    if (opName == "set_camera") {
        if (!op.contains("target") || !op["target"].is_string()) {
            res.error = OpError{"invalid_argument", "set_camera requires string 'target'"};
            return res;
        }
        if (op.contains("position") && !validateVec3(op["position"], res.error, "position")) {
            return res;
        }
        if (op.contains("lookAt") && !validateVec3(op["lookAt"], res.error, "lookAt")) {
            return res;
        }
        if (op.contains("fov") && (!isFiniteJsonNumber(op["fov"]) || op["fov"].get<double>() <= 0.0)) {
            res.error = OpError{"invalid_argument", "set_camera fov must be positive finite number"};
            return res;
        }
        const auto idx = resolveModel3dTarget(objects, op["target"].get<std::string>(), res.error);
        if (!idx.has_value()) {
            return res;
        }
        Ordered& obj = objects[*idx];
        const Ordered before = obj;
        if (!obj.contains("camera") || !obj["camera"].is_object()) {
            obj["camera"] = Ordered::object();
        }
        if (op.contains("position")) {
            obj["position"] = op["position"];
        }
        if (op.contains("lookAt")) {
            obj["camera"]["lookAt"] = op["lookAt"];
        }
        if (op.contains("fov")) {
            obj["camera"]["fov"] = op["fov"];
        }
        for (const auto& [k, v] : op.items()) {
            if (k == "op" || k == "target" || k == "position" || k == "lookAt" || k == "fov") {
                continue;
            }
            obj["camera"][k] = v;
        }
        res.ok = true;
        res.changed = (obj != before);
        return res;
    }

    if (opName == "replace_scene") {
        if (!op.contains("scene") || !op["scene"].is_object()) {
            res.error = OpError{"invalid_argument", "replace_scene requires 'scene' object"};
            return res;
        }
        Ordered nextDoc = op["scene"];
        ensureModel3dStructure(nextDoc);
        const bool changed = (nextDoc != doc);
        doc = std::move(nextDoc);
        res.ok = true;
        res.changed = changed;
        return res;
    }

    res.error = OpError{"unknown_op", "Unsupported model3d op: " + opName};
    return res;
}

Ordered computeModel3dDelta(const Ordered& before, const Ordered& after, bool /*wrapped*/) {
    Ordered delta = Ordered::object();
    delta["kind"] = "model3d";

    const Ordered emptyArr = Ordered::array();
    const Ordered& bObjs = (before.contains("objects") && before["objects"].is_array()) ? before["objects"] : emptyArr;
    const Ordered& aObjs = (after.contains("objects") && after["objects"].is_array()) ? after["objects"] : emptyArr;
    if (bObjs != aObjs) {
        std::unordered_map<std::string, const Ordered*> bMap;
        for (const auto& o : bObjs) {
            bMap[objectIdOf(o)] = &o;
        }
        std::unordered_set<std::string> aIds;
        Ordered removed = Ordered::array();
        Ordered upserted = Ordered::array();
        for (const auto& o : aObjs) {
            const std::string id = objectIdOf(o);
            aIds.insert(id);
            auto it = bMap.find(id);
            if (it == bMap.end() || *(it->second) != o) {
                upserted.push_back(o);
            }
        }
        for (const auto& o : bObjs) {
            const std::string id = objectIdOf(o);
            if (!aIds.contains(id)) {
                removed.push_back(id);
            }
        }
        Ordered objsDelta = Ordered::object();
        if (!removed.empty()) {
            objsDelta["removed"] = std::move(removed);
        }
        if (!upserted.empty()) {
            objsDelta["upserted"] = std::move(upserted);
        }
        delta["objects"] = std::move(objsDelta);
    }

    const Ordered bSel = before.contains("selectedTarget") ? before["selectedTarget"] : Ordered(nullptr);
    const Ordered aSel = after.contains("selectedTarget") ? after["selectedTarget"] : Ordered(nullptr);
    if (bSel != aSel) {
        delta["selectedTarget"] = aSel;
    }

    Ordered metaSet = Ordered::object();
    Ordered metaUnset = Ordered::array();
    for (const auto& [k, v] : after.items()) {
        if (k == "objects" || k == "selectedTarget") {
            continue;
        }
        if (!before.contains(k) || before[k] != v) {
            metaSet[k] = v;
        }
    }
    for (const auto& [k, v] : before.items()) {
        if (k == "objects" || k == "selectedTarget") {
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

    delta["blobSha256"] = sha256Hex(savejson::stringify(after, 0));
    return delta;
}

bool applyModel3dDelta(Ordered& doc, bool /*wrapped*/, const Ordered& delta, OpError& err) {
    if (!delta.is_object() || delta.value("kind", std::string{}) != "model3d") {
        err = OpError{"invalid_delta", "Expected model3d delta with kind 'model3d'"};
        return false;
    }
    ensureModel3dStructure(doc);

    if (delta.contains("objects") && delta["objects"].is_object()) {
        const Ordered& od = delta["objects"];
        Ordered& objects = doc["objects"];
        if (od.contains("removed") && od["removed"].is_array()) {
            std::unordered_set<std::string> rm;
            for (const auto& id : od["removed"]) {
                if (id.is_string()) {
                    rm.insert(id.get<std::string>());
                }
            }
            Ordered kept = Ordered::array();
            for (auto& o : objects) {
                if (!rm.contains(objectIdOf(o))) {
                    kept.push_back(std::move(o));
                }
            }
            objects = std::move(kept);
        }
        if (od.contains("upserted") && od["upserted"].is_array()) {
            for (const auto& u : od["upserted"]) {
                const std::string id = objectIdOf(u);
                if (id.empty()) {
                    continue;
                }
                bool found = false;
                for (auto& existing : objects) {
                    if (objectIdOf(existing) == id) {
                        existing = u;
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    objects.push_back(u);
                }
            }
        }
    }

    if (delta.contains("selectedTarget")) {
        doc["selectedTarget"] = delta["selectedTarget"];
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
