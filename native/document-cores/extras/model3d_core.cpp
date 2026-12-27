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

bool validateBoneMap(const Ordered& mapVal, OpError& err, std::string_view label) {
    if (!mapVal.is_object()) {
        err = OpError{"invalid_argument", std::string(label) + " must be an object mapping bone names to [x,y,z]"};
        return false;
    }
    for (const auto& [bk, bv] : mapVal.items()) {
        if (bk.empty()) {
            err = OpError{"invalid_argument", std::string(label) + " bone name must be non-empty"};
            return false;
        }
        if (!validateVec3(bv, err, std::string(label) + "." + bk)) {
            return false;
        }
    }
    return true;
}

bool validateAimObject(const Ordered& aimVal, OpError& err) {
    if (!aimVal.is_object()) {
        err = OpError{"invalid_argument", "aim must be an object with optional leftArm/rightArm vec3"};
        return false;
    }
    for (const auto& [ak, av] : aimVal.items()) {
        if (ak != "leftArm" && ak != "rightArm") {
            err = OpError{"invalid_argument", "aim supports only 'leftArm' and 'rightArm', got: " + ak};
            return false;
        }
        if (!validateVec3(av, err, "aim." + ak)) {
            return false;
        }
    }
    return true;
}

// Collects distinct alias strings (both `id` and `uuid`) for an object.
std::vector<std::string> objectAliasesOf(const Ordered& obj) {
    std::vector<std::string> aliases;
    if (!obj.is_object()) {
        return aliases;
    }
    if (obj.contains("id") && obj["id"].is_string()) {
        const std::string id = obj["id"].get<std::string>();
        if (!id.empty()) {
            aliases.push_back(id);
        }
    }
    if (obj.contains("uuid") && obj["uuid"].is_string()) {
        const std::string uuid = obj["uuid"].get<std::string>();
        if (!uuid.empty() && (aliases.empty() || aliases[0] != uuid)) {
            aliases.push_back(uuid);
        }
    }
    return aliases;
}

// Resolves a model3d target by:
//   1. exact id or uuid alias match across all objects
//   2. exact 12-hex prefix match against 32-hex id or uuid (deduped per object)
//   3. unambiguous case-insensitive object name match
std::optional<std::size_t> resolveModel3dTarget(
    const Ordered& objects,
    std::string_view target,
    OpError& err) {
    // 1. Exact id or uuid match.
    std::optional<std::size_t> exactMatch;
    for (std::size_t i = 0; i < objects.size(); ++i) {
        const auto aliases = objectAliasesOf(objects[i]);
        bool matchedThis = false;
        for (const auto& alias : aliases) {
            if (alias == target) {
                matchedThis = true;
                break;
            }
        }
        if (matchedThis) {
            if (exactMatch.has_value()) {
                err = OpError{"ambiguous_id", "Object identifier is ambiguous: " + std::string(target)};
                return std::nullopt;
            }
            exactMatch = i;
        }
    }
    if (exactMatch.has_value()) {
        return exactMatch;
    }

    // 2. Exact 12-char lowercase hex prefix match against 32-char lowercase hex id/uuid.
    if (isLowerHexString(target, 12U)) {
        std::optional<std::size_t> prefixMatch;
        for (std::size_t i = 0; i < objects.size(); ++i) {
            const auto aliases = objectAliasesOf(objects[i]);
            bool matchedThis = false;
            for (const auto& alias : aliases) {
                if (isLowerHexString(alias, 32U) && alias.starts_with(target)) {
                    matchedThis = true;
                    break;
                }
            }
            if (matchedThis) {
                if (prefixMatch.has_value()) {
                    err = OpError{"ambiguous_id", "Object prefix is ambiguous: " + std::string(target)};
                    return std::nullopt;
                }
                prefixMatch = i;
            }
        }
        if (prefixMatch.has_value()) {
            return prefixMatch;
        }
    }

    // 3. Case-insensitive name match.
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
        if (op.contains("reset") && !op["reset"].is_boolean()) {
            res.error = OpError{"invalid_argument", "pose_figure.reset must be boolean"};
            return res;
        }
        const bool reset = op.value("reset", false);
        const bool hasBones = op.contains("bones");
        const bool hasLookAt = op.contains("lookAt");
        const bool hasAim = op.contains("aim");
        const bool hasJoints = op.contains("joints");
        if (hasBones && !validateBoneMap(op["bones"], res.error, "bones")) {
            return res;
        }
        if (hasLookAt && !validateVec3(op["lookAt"], res.error, "lookAt")) {
            return res;
        }
        if (hasAim && !validateAimObject(op["aim"], res.error)) {
            return res;
        }
        if (hasJoints && !validateBoneMap(op["joints"], res.error, "joints")) {
            return res;
        }
        if (!reset && !hasBones && !hasLookAt && !hasAim && !hasJoints) {
            res.error = OpError{"invalid_argument", "pose_figure requires at least one of bones, lookAt, aim, or reset: true"};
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
        if (reset) {
            obj["figure"].erase("bones");
            obj["figure"].erase("lookAt");
            obj["figure"].erase("aim");
            obj["figure"].erase("joints");
        }
        if (hasBones) {
            if (!obj["figure"].contains("bones") || !obj["figure"]["bones"].is_object()) {
                obj["figure"]["bones"] = Ordered::object();
            }
            for (const auto& [bk, bv] : op["bones"].items()) {
                obj["figure"]["bones"][bk] = bv;
            }
            if (obj["figure"]["bones"].empty()) {
                obj["figure"].erase("bones");
            }
        }
        if (hasLookAt) {
            obj["figure"]["lookAt"] = op["lookAt"];
        }
        if (hasAim) {
            if (!obj["figure"].contains("aim") || !obj["figure"]["aim"].is_object()) {
                obj["figure"]["aim"] = Ordered::object();
            }
            for (const auto& [ak, av] : op["aim"].items()) {
                obj["figure"]["aim"][ak] = av;
            }
        }
        if (hasJoints) {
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
        if (op.contains("clear") && !op["clear"].is_boolean()) {
            res.error = OpError{"invalid_argument", "key_figure_pose.clear must be boolean"};
            return res;
        }
        const bool clear = op.value("clear", false);
        if (!clear) {
            if (!op.contains("atMs") || !isFiniteJsonNumber(op["atMs"]) || op["atMs"].get<double>() < 0.0) {
                res.error = OpError{"invalid_argument", "key_figure_pose requires non-negative finite 'atMs' or clear: true"};
                return res;
            }
            if (op.contains("pose") && (!op["pose"].is_string() || op["pose"].get<std::string>().empty())) {
                res.error = OpError{"invalid_argument", "key_figure_pose.pose must be a non-empty string"};
                return res;
            }
            if (op.contains("bones") && !validateBoneMap(op["bones"], res.error, "bones")) {
                return res;
            }
            if (op.contains("lookAt") && !validateVec3(op["lookAt"], res.error, "lookAt")) {
                return res;
            }
            if (op.contains("aim") && !validateAimObject(op["aim"], res.error)) {
                return res;
            }
            if (op.contains("joints") && !validateBoneMap(op["joints"], res.error, "joints")) {
                return res;
            }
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
        if (clear) {
            obj["figure"]["keyframes"] = Ordered::array();
            obj["figure"].erase("keys");
        } else {
            if (!obj["figure"].contains("keyframes") || !obj["figure"]["keyframes"].is_array()) {
                obj["figure"]["keyframes"] = Ordered::array();
            }
            const double atMsVal = op["atMs"].get<double>();
            Ordered kf = Ordered::object();
            kf["atMs"] = op["atMs"];
            if (op.contains("pose")) {
                kf["pose"] = op["pose"];
            }
            if (op.contains("bones") && !op["bones"].empty()) {
                kf["bones"] = op["bones"];
            }
            if (op.contains("lookAt")) {
                kf["lookAt"] = op["lookAt"];
            }
            if (op.contains("aim") && !op["aim"].empty()) {
                kf["aim"] = op["aim"];
            }
            if (op.contains("joints") && !op["joints"].empty()) {
                kf["joints"] = op["joints"];
            }
            Ordered nextKfs = Ordered::array();
            bool inserted = false;
            for (auto& existing : obj["figure"]["keyframes"]) {
                if (existing.is_object() && existing.contains("atMs") && isFiniteJsonNumber(existing["atMs"])) {
                    const double existingTime = existing["atMs"].get<double>();
                    if (existingTime == atMsVal) {
                        continue;
                    }
                    if (!inserted && existingTime > atMsVal) {
                        nextKfs.push_back(kf);
                        inserted = true;
                    }
                }
                nextKfs.push_back(std::move(existing));
            }
            if (!inserted) {
                nextKfs.push_back(std::move(kf));
            }
            obj["figure"]["keyframes"] = std::move(nextKfs);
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
        std::vector<std::string> bOrder;
        bOrder.reserve(bObjs.size());
        for (const auto& o : bObjs) {
            const std::string id = objectIdOf(o);
            bMap[id] = &o;
            bOrder.push_back(id);
        }
        std::unordered_set<std::string> aIds;
        std::vector<std::string> aOrder;
        aOrder.reserve(aObjs.size());
        Ordered removed = Ordered::array();
        Ordered upserted = Ordered::array();
        for (const auto& o : aObjs) {
            const std::string id = objectIdOf(o);
            aIds.insert(id);
            aOrder.push_back(id);
            auto it = bMap.find(id);
            if (it == bMap.end() || *(it->second) != o) {
                upserted.push_back(o);
            }
        }
        for (const auto& id : bOrder) {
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
        if (bOrder != aOrder) {
            Ordered orderArr = Ordered::array();
            for (const auto& id : aOrder) {
                orderArr.push_back(id);
            }
            objsDelta["order"] = std::move(orderArr);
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

    if (delta.contains("objects")) {
        if (!delta["objects"].is_object()) {
            err = OpError{"invalid_delta", "model3d objects delta must be an object"};
            return false;
        }
        const Ordered& od = delta["objects"];
        Ordered& objects = doc["objects"];
        if (od.contains("removed")) {
            if (!od["removed"].is_array()) {
                err = OpError{"invalid_delta", "model3d objects.removed must be an array"};
                return false;
            }
            std::unordered_set<std::string> rm;
            for (const auto& id : od["removed"]) {
                if (!id.is_string()) {
                    err = OpError{"invalid_delta", "model3d objects.removed entries must be strings"};
                    return false;
                }
                rm.insert(id.get<std::string>());
            }
            Ordered kept = Ordered::array();
            for (auto& o : objects) {
                if (!rm.contains(objectIdOf(o))) {
                    kept.push_back(std::move(o));
                }
            }
            objects = std::move(kept);
        }
        if (od.contains("upserted")) {
            if (!od["upserted"].is_array()) {
                err = OpError{"invalid_delta", "model3d objects.upserted must be an array"};
                return false;
            }
            for (const auto& u : od["upserted"]) {
                const std::string id = objectIdOf(u);
                if (id.empty()) {
                    err = OpError{"invalid_delta", "model3d objects.upserted entries must have non-empty id or uuid"};
                    return false;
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
        if (od.contains("order")) {
            if (!reorderArrayDeterministically(
                    objects,
                    od["order"],
                    [](const Ordered& o) { return objectIdOf(o); },
                    err,
                    "model3d objects")) {
                return false;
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
