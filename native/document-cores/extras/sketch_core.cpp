#include "extras/extras_internal.h"

#include <set>
#include <unordered_map>
#include <unordered_set>

namespace nodetool::document_cores::extras::detail {

namespace {

Ordered& sketchRoot(Ordered& doc, bool wrapped) {
    return wrapped ? doc["sketch"] : doc;
}

const Ordered& sketchRootConst(const Ordered& doc, bool wrapped) {
    return wrapped ? doc.at("sketch") : doc;
}

Ordered& bindingsArray(Ordered& doc, bool /*wrapped*/) {
    if (!doc.contains("layerBindings") || !doc["layerBindings"].is_array()) {
        doc["layerBindings"] = Ordered::array();
    }
    return doc["layerBindings"];
}

const Ordered* bindingsArrayConst(const Ordered& doc) {
    auto it = doc.find("layerBindings");
    if (it != doc.end() && it->is_array()) {
        return &(*it);
    }
    return nullptr;
}

bool validateNoInlineBase64Value(const Ordered& val, OpError& err) {
    if (val.is_string()) {
        if (isInlineDataUrl(val.get<std::string>())) {
            err = OpError{
                "inline_base64_rejected",
                "Inline data: base64 pixel URLs are forbidden in sketch documents; externalize to ntlayer:<sha256>"};
            return false;
        }
        return true;
    }
    if (val.is_array()) {
        for (const auto& item : val) {
            if (!validateNoInlineBase64Value(item, err)) {
                return false;
            }
        }
        return true;
    }
    if (val.is_object()) {
        for (const auto& [k, v] : val.items()) {
            if (k == "blobRef" && !v.is_null()) {
                if (!v.is_string()) {
                    err = OpError{"invalid_blob_ref", "blobRef must be a string or null"};
                    return false;
                }
                const std::string ref = v.get<std::string>();
                if (isInlineDataUrl(ref)) {
                    err = OpError{
                        "inline_base64_rejected",
                        "Inline data: base64 pixel URLs are forbidden in blobRef; use ntlayer:<sha256>"};
                    return false;
                }
                if (!isValidSketchBlobRef(ref)) {
                    err = OpError{
                        "invalid_blob_ref",
                        "blobRef must match ntlayer:<64 lowercase hex sha256>"};
                    return false;
                }
            }
            if (!validateNoInlineBase64Value(v, err)) {
                return false;
            }
        }
    }
    return true;
}

bool validateTransformObject(const Ordered& transform, OpError& err) {
    if (!transform.is_object()) {
        err = OpError{"invalid_argument", "transform must be an object"};
        return false;
    }
    for (const char* key : {"x", "y", "scaleX", "scaleY", "rotation"}) {
        if (transform.contains(key) && !isFiniteJsonNumber(transform[key])) {
            err = OpError{"invalid_argument", std::string("transform.") + key + " must be a finite number"};
            return false;
        }
    }
    return true;
}

bool validateBoundsObject(const Ordered& bounds, OpError& err) {
    if (!bounds.is_object()) {
        err = OpError{"invalid_argument", "contentBounds must be an object or null"};
        return false;
    }
    for (const char* key : {"x", "y", "width", "height"}) {
        if (!bounds.contains(key) || !isFiniteJsonNumber(bounds[key])) {
            err = OpError{"invalid_argument", std::string("contentBounds.") + key + " must be a finite number"};
            return false;
        }
    }
    if (bounds["width"].get<double>() < 0.0 || bounds["height"].get<double>() < 0.0) {
        err = OpError{"invalid_argument", "contentBounds width and height must be non-negative"};
        return false;
    }
    return true;
}

bool isValidLayerType(std::string_view type) noexcept {
    return type == "raster" || type == "mask" || type == "group" || type == "vector";
}

bool validateCanvasObject(const Ordered& canvas, OpError& err) {
    if (!canvas.is_object()) {
        err = OpError{"invalid_argument", "canvas must be an object"};
        return false;
    }
    if (!validateNoInlineBase64Value(canvas, err)) {
        return false;
    }
    if (canvas.contains("width") && (!isFiniteJsonNumber(canvas["width"]) || canvas["width"].get<double>() <= 0.0)) {
        err = OpError{"invalid_argument", "canvas.width must be a positive finite number"};
        return false;
    }
    if (canvas.contains("height") && (!isFiniteJsonNumber(canvas["height"]) || canvas["height"].get<double>() <= 0.0)) {
        err = OpError{"invalid_argument", "canvas.height must be a positive finite number"};
        return false;
    }
    if (canvas.contains("backgroundColor") && !canvas["backgroundColor"].is_string()) {
        err = OpError{"invalid_argument", "canvas.backgroundColor must be a string"};
        return false;
    }
    return true;
}

bool validateLayerFields(const Ordered& layer, bool isPatch, OpError& err) {
    if (!layer.is_object()) {
        err = OpError{"invalid_argument", isPatch ? "patch must be an object" : "layer must be an object"};
        return false;
    }
    if (!validateNoInlineBase64Value(layer, err)) {
        return false;
    }
    if (layer.contains("name") && !layer["name"].is_string()) {
        err = OpError{"invalid_argument", "layer.name must be a string"};
        return false;
    }
    if (layer.contains("type") && (!layer["type"].is_string() || !isValidLayerType(layer["type"].get<std::string>()))) {
        err = OpError{"invalid_argument", "layer.type must be raster|mask|group|vector"};
        return false;
    }
    if (layer.contains("visible") && !layer["visible"].is_boolean()) {
        err = OpError{"invalid_argument", "layer.visible must be boolean"};
        return false;
    }
    if (layer.contains("locked") && !layer["locked"].is_boolean()) {
        err = OpError{"invalid_argument", "layer.locked must be boolean"};
        return false;
    }
    if (layer.contains("opacity") &&
        (!isFiniteJsonNumber(layer["opacity"]) ||
         layer["opacity"].get<double>() < 0.0 ||
         layer["opacity"].get<double>() > 1.0)) {
        err = OpError{"invalid_argument", "layer.opacity must be a finite number in [0, 1]"};
        return false;
    }
    if (layer.contains("blendMode") &&
        (!layer["blendMode"].is_string() || layer["blendMode"].get<std::string>().empty())) {
        err = OpError{"invalid_argument", "layer.blendMode must be a non-empty string"};
        return false;
    }
    if (layer.contains("parentId") && !layer["parentId"].is_null() && !layer["parentId"].is_string()) {
        err = OpError{"invalid_argument", "layer.parentId must be string or null"};
        return false;
    }
    if (layer.contains("exposedAsInput") && !layer["exposedAsInput"].is_boolean()) {
        err = OpError{"invalid_argument", "layer.exposedAsInput must be boolean"};
        return false;
    }
    if (layer.contains("exposedAsOutput") && !layer["exposedAsOutput"].is_boolean()) {
        err = OpError{"invalid_argument", "layer.exposedAsOutput must be boolean"};
        return false;
    }
    if (layer.contains("transform") && !validateTransformObject(layer["transform"], err)) {
        return false;
    }
    if (layer.contains("contentBounds") && !layer["contentBounds"].is_null() &&
        !validateBoundsObject(layer["contentBounds"], err)) {
        return false;
    }
    if (!isPatch) {
        if (!layer.contains("name") || !layer["name"].is_string()) {
            err = OpError{"invalid_argument", "layer requires string 'name'"};
            return false;
        }
        if (!layer.contains("type") || !layer["type"].is_string() ||
            !isValidLayerType(layer["type"].get<std::string>())) {
            err = OpError{"invalid_argument", "layer requires valid 'type'"};
            return false;
        }
    }
    return true;
}

bool validateSketchSetup(const Ordered& setup, OpError& err) {
    if (setup.is_null()) {
        return true;
    }
    if (!setup.is_object()) {
        err = OpError{"invalid_argument", "sketch setup must be an object or null"};
        return false;
    }
    return validateNoInlineBase64Value(setup, err);
}

std::vector<std::string> collectLayerIds(const Ordered& layers) {
    std::vector<std::string> ids;
    ids.reserve(layers.size());
    for (const auto& layer : layers) {
        ids.push_back(layer.is_object() ? layer.value("id", std::string{}) : std::string{});
    }
    return ids;
}

bool createsParentCycle(
    const Ordered& layers,
    std::string_view layerId,
    std::string_view candidateParentId) {
    std::unordered_map<std::string, std::string> parentById;
    for (const auto& l : layers) {
        if (l.is_object() && l.contains("id") && l["id"].is_string() &&
            l.contains("parentId") && l["parentId"].is_string()) {
            parentById[l["id"].get<std::string>()] = l["parentId"].get<std::string>();
        }
    }
    std::string cur(candidateParentId);
    std::unordered_set<std::string> visited;
    while (!cur.empty()) {
        if (cur == layerId) {
            return true;
        }
        if (!visited.insert(cur).second) {
            return true;
        }
        auto it = parentById.find(cur);
        if (it == parentById.end()) {
            break;
        }
        cur = it->second;
    }
    return false;
}

void ensureSketchStructure(Ordered& root) {
    if (!root.contains("version")) {
        root["version"] = 3;
    }
    if (!root.contains("canvas") || !root["canvas"].is_object()) {
        Ordered canvas = Ordered::object();
        canvas["width"] = 1024;
        canvas["height"] = 1024;
        canvas["backgroundColor"] = "#ffffff";
        root["canvas"] = std::move(canvas);
    }
    if (!root.contains("layers") || !root["layers"].is_array()) {
        root["layers"] = Ordered::array();
    }
    if (!root.contains("activeLayerId")) {
        root["activeLayerId"] = "";
    }
    if (!root.contains("maskLayerId")) {
        root["maskLayerId"] = nullptr;
    }
}

} // namespace

Ordered makeDefaultSketchDocument() {
    Ordered sketch = Ordered::object();
    sketch["version"] = 3;
    Ordered canvas = Ordered::object();
    canvas["width"] = 1024;
    canvas["height"] = 1024;
    canvas["backgroundColor"] = "#ffffff";
    sketch["canvas"] = std::move(canvas);
    sketch["layers"] = Ordered::array();
    sketch["activeLayerId"] = "";
    sketch["maskLayerId"] = nullptr;

    Ordered doc = Ordered::object();
    doc["sketch"] = std::move(sketch);
    doc["layerBindings"] = Ordered::array();
    return doc;
}

bool initSketchDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err) {
    if (!parsed.is_object()) {
        err = OpError{"invalid_document", "Sketch document must be a JSON object"};
        return false;
    }
    if (!validateNoInlineBase64Value(parsed, err)) {
        return false;
    }
    outDoc = parsed;
    if (outDoc.contains("sketch") && outDoc["sketch"].is_object()) {
        outWrapped = true;
        ensureSketchStructure(outDoc["sketch"]);
        if (!outDoc.contains("layerBindings") || !outDoc["layerBindings"].is_array()) {
            outDoc["layerBindings"] = Ordered::array();
        }
    } else {
        outWrapped = false;
        ensureSketchStructure(outDoc);
    }
    Ordered& root = sketchRoot(outDoc, outWrapped);
    if (!validateCanvasObject(root["canvas"], err)) {
        return false;
    }
    if (root.contains("setup") && !validateSketchSetup(root["setup"], err)) {
        return false;
    }
    for (const auto& layer : root["layers"]) {
        if (!validateLayerFields(layer, false, err)) {
            return false;
        }
    }
    return true;
}

SingleOpResult executeSketchOp(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    SingleOpResult res;
    if (!op.is_object() || !op.contains("op") || !op["op"].is_string()) {
        res.error = OpError{"invalid_op", "Sketch op must be an object with string 'op'"};
        return res;
    }
    const std::string opName = op["op"].get<std::string>();
    Ordered& root = sketchRoot(doc, wrapped);
    ensureSketchStructure(root);
    Ordered& layers = root["layers"];

    if (opName == "addLayer") {
        if (!op.contains("layer") || !op["layer"].is_object()) {
            res.error = OpError{"invalid_argument", "addLayer requires 'layer' object"};
            return res;
        }
        Ordered layer = op["layer"];
        if (!validateNoInlineBase64Value(layer, res.error)) {
            return res;
        }
        if (!layer.contains("name") || !layer["name"].is_string()) {
            res.error = OpError{"invalid_argument", "addLayer requires string layer.name"};
            return res;
        }
        if (!layer.contains("type") || !layer["type"].is_string() ||
            !isValidLayerType(layer["type"].get<std::string>())) {
            res.error = OpError{"invalid_argument", "addLayer requires valid layer.type"};
            return res;
        }
        if (layer.contains("opacity")) {
            if (!isFiniteJsonNumber(layer["opacity"]) ||
                layer["opacity"].get<double>() < 0.0 ||
                layer["opacity"].get<double>() > 1.0) {
                res.error = OpError{"invalid_argument", "layer.opacity must be in [0, 1]"};
                return res;
            }
        } else {
            layer["opacity"] = 1;
        }
        if (!layer.contains("visible")) {
            layer["visible"] = true;
        } else if (!layer["visible"].is_boolean()) {
            res.error = OpError{"invalid_argument", "layer.visible must be boolean"};
            return res;
        }
        if (!layer.contains("locked")) {
            layer["locked"] = false;
        } else if (!layer["locked"].is_boolean()) {
            res.error = OpError{"invalid_argument", "layer.locked must be boolean"};
            return res;
        }
        if (!layer.contains("blendMode")) {
            layer["blendMode"] = "normal";
        } else if (!layer["blendMode"].is_string() || layer["blendMode"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "layer.blendMode must be a non-empty string"};
            return res;
        }
        if (layer.contains("transform") && !validateTransformObject(layer["transform"], res.error)) {
            return res;
        }
        if (layer.contains("contentBounds") && !layer["contentBounds"].is_null() &&
            !validateBoundsObject(layer["contentBounds"], res.error)) {
            return res;
        }

        const auto existingIds = collectLayerIds(layers);
        std::string id;
        if (layer.contains("id") && layer["id"].is_string() && !layer["id"].get<std::string>().empty()) {
            id = layer["id"].get<std::string>();
        } else {
            id = mintDeterministicId(idSeed, batchOpIndex, 0U);
            layer["id"] = id;
            res.idMap["layer"] = id;
        }
        for (const auto& existing : existingIds) {
            if (existing == id) {
                res.error = OpError{"duplicate_id", "Layer already exists: " + id};
                return res;
            }
        }
        if (layer.contains("parentId") && !layer["parentId"].is_null()) {
            if (!layer["parentId"].is_string()) {
                res.error = OpError{"invalid_argument", "layer.parentId must be string or null"};
                return res;
            }
            const auto parentIdx = resolveIdIndex(existingIds, layer["parentId"].get<std::string>(), res.error, "Parent layer");
            if (!parentIdx.has_value()) {
                return res;
            }
            layer["parentId"] = existingIds[*parentIdx];
        }

        std::size_t insertIdx = layers.size();
        if (op.contains("index")) {
            if (!isNonNegativeIntJson(op["index"], insertIdx) || insertIdx > layers.size()) {
                res.error = OpError{"invalid_argument", "addLayer index out of bounds"};
                return res;
            }
        }
        layers.insert(layers.begin() + static_cast<std::ptrdiff_t>(insertIdx), std::move(layer));
        if (!root.contains("activeLayerId") || !root["activeLayerId"].is_string() ||
            root["activeLayerId"].get<std::string>().empty()) {
            root["activeLayerId"] = id;
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "removeLayer") {
        if (!op.contains("layerId") || !op["layerId"].is_string()) {
            res.error = OpError{"invalid_argument", "removeLayer requires string 'layerId'"};
            return res;
        }
        const auto ids = collectLayerIds(layers);
        const auto targetIdx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
        if (!targetIdx.has_value()) {
            return res;
        }
        bool cascade = true;
        if (op.contains("cascadeChildren")) {
            if (!op["cascadeChildren"].is_boolean()) {
                res.error = OpError{"invalid_argument", "removeLayer cascadeChildren must be a boolean"};
                return res;
            }
            cascade = op["cascadeChildren"].get<bool>();
        }
        const std::string targetId = ids[*targetIdx];

        std::unordered_set<std::string> removed;
        removed.insert(targetId);
        if (cascade) {
            bool grew = true;
            while (grew) {
                grew = false;
                for (const auto& l : layers) {
                    if (l.is_object() && l.contains("parentId") && l["parentId"].is_string() &&
                        removed.contains(l["parentId"].get<std::string>())) {
                        const std::string lid = l.value("id", std::string{});
                        if (!lid.empty() && removed.insert(lid).second) {
                            grew = true;
                        }
                    }
                }
            }
        }

        Ordered nextLayers = Ordered::array();
        for (auto& l : layers) {
            const std::string lid = l.value("id", std::string{});
            if (removed.contains(lid)) {
                continue;
            }
            if (!cascade && l.contains("parentId") && l["parentId"].is_string() &&
                l["parentId"].get<std::string>() == targetId) {
                l["parentId"] = nullptr;
            }
            nextLayers.push_back(std::move(l));
        }
        layers = std::move(nextLayers);

        if (doc.contains("layerBindings") && doc["layerBindings"].is_array()) {
            Ordered nextBindings = Ordered::array();
            for (auto& b : doc["layerBindings"]) {
                const std::string bid = b.is_object() ? b.value("layerId", std::string{}) : std::string{};
                if (!removed.contains(bid)) {
                    nextBindings.push_back(std::move(b));
                }
            }
            doc["layerBindings"] = std::move(nextBindings);
        }

        if (root["activeLayerId"].is_string() && removed.contains(root["activeLayerId"].get<std::string>())) {
            root["activeLayerId"] = layers.empty() ? std::string{} : layers[0].value("id", std::string{});
        }
        if (root["maskLayerId"].is_string() && removed.contains(root["maskLayerId"].get<std::string>())) {
            root["maskLayerId"] = nullptr;
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "updateLayer") {
        if (!op.contains("layerId") || !op["layerId"].is_string() ||
            !op.contains("patch") || !op["patch"].is_object()) {
            res.error = OpError{"invalid_argument", "updateLayer requires 'layerId' and object 'patch'"};
            return res;
        }
        const Ordered& patchObj = op["patch"];
        if (!validateLayerFields(patchObj, true, res.error)) {
            return res;
        }
        const auto ids = collectLayerIds(layers);
        const auto idx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
        if (!idx.has_value()) {
            return res;
        }

        Ordered& layer = layers[*idx];
        const Ordered beforeLayer = layer;
        for (const auto& [k, v] : patchObj.items()) {
            if (k == "id") {
                continue;
            }
            if (k == "parentId") {
                if (v.is_null()) {
                    layer["parentId"] = nullptr;
                } else if (v.is_string()) {
                    const auto pIdx = resolveIdIndex(ids, v.get<std::string>(), res.error, "Parent layer");
                    if (!pIdx.has_value()) {
                        return res;
                    }
                    if (createsParentCycle(layers, ids[*idx], ids[*pIdx])) {
                        res.error = OpError{"invalid_argument", "Layer parentId would create a cycle"};
                        return res;
                    }
                    layer["parentId"] = ids[*pIdx];
                } else {
                    res.error = OpError{"invalid_argument", "patch.parentId must be string or null"};
                    return res;
                }
            } else if (k == "transform" && layer.contains("transform") && layer["transform"].is_object()) {
                layer["transform"] = deepMergeObjects(layer["transform"], v);
            } else {
                layer[k] = v;
            }
        }
        res.ok = true;
        res.changed = (layer != beforeLayer);
        return res;
    }

    if (opName == "setLayerVisibility") {
        if (!op.contains("layerId") || !op["layerId"].is_string() ||
            !op.contains("visible") || !op["visible"].is_boolean()) {
            res.error = OpError{"invalid_argument", "setLayerVisibility requires 'layerId' and boolean 'visible'"};
            return res;
        }
        const auto ids = collectLayerIds(layers);
        const auto idx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
        if (!idx.has_value()) {
            return res;
        }
        const bool nextVis = op["visible"].get<bool>();
        const bool prevVis = layers[*idx].value("visible", true);
        layers[*idx]["visible"] = nextVis;
        res.ok = true;
        res.changed = (nextVis != prevVis);
        return res;
    }

    if (opName == "setLayerOpacity") {
        if (!op.contains("layerId") || !op["layerId"].is_string() ||
            !op.contains("opacity") || !isFiniteJsonNumber(op["opacity"])) {
            res.error = OpError{"invalid_argument", "setLayerOpacity requires 'layerId' and finite 'opacity'"};
            return res;
        }
        const double opacity = op["opacity"].get<double>();
        if (opacity < 0.0 || opacity > 1.0) {
            res.error = OpError{"invalid_argument", "opacity must be in [0, 1]"};
            return res;
        }
        const auto ids = collectLayerIds(layers);
        const auto idx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
        if (!idx.has_value()) {
            return res;
        }
        const Ordered before = layers[*idx].contains("opacity") ? layers[*idx]["opacity"] : Ordered(nullptr);
        layers[*idx]["opacity"] = op["opacity"];
        res.ok = true;
        res.changed = (layers[*idx]["opacity"] != before);
        return res;
    }

    if (opName == "setLayerBlendMode") {
        if (!op.contains("layerId") || !op["layerId"].is_string() ||
            !op.contains("blendMode") || !op["blendMode"].is_string() ||
            op["blendMode"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "setLayerBlendMode requires 'layerId' and non-empty 'blendMode'"};
            return res;
        }
        const auto ids = collectLayerIds(layers);
        const auto idx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
        if (!idx.has_value()) {
            return res;
        }
        const std::string mode = op["blendMode"].get<std::string>();
        const std::string prev = layers[*idx].value("blendMode", std::string{"normal"});
        layers[*idx]["blendMode"] = mode;
        res.ok = true;
        res.changed = (mode != prev);
        return res;
    }

    if (opName == "setLayerTransform") {
        if (!op.contains("layerId") || !op["layerId"].is_string() ||
            !op.contains("transform") || !validateTransformObject(op["transform"], res.error)) {
            if (res.error.code.empty()) {
                res.error = OpError{"invalid_argument", "setLayerTransform requires 'layerId' and 'transform'"};
            }
            return res;
        }
        const auto ids = collectLayerIds(layers);
        const auto idx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
        if (!idx.has_value()) {
            return res;
        }
        const Ordered before = layers[*idx].contains("transform") ? layers[*idx]["transform"] : Ordered::object();
        layers[*idx]["transform"] = deepMergeObjects(before, op["transform"]);
        res.ok = true;
        res.changed = (layers[*idx]["transform"] != before);
        return res;
    }

    if (opName == "setLayerBlobRef") {
        if (!op.contains("layerId") || !op["layerId"].is_string() || !op.contains("blobRef")) {
            res.error = OpError{"invalid_argument", "setLayerBlobRef requires 'layerId' and 'blobRef'"};
            return res;
        }
        const Ordered& refVal = op["blobRef"];
        if (!refVal.is_null()) {
            if (!refVal.is_string()) {
                res.error = OpError{"invalid_blob_ref", "blobRef must be ntlayer:<sha256> or null"};
                return res;
            }
            const std::string ref = refVal.get<std::string>();
            if (isInlineDataUrl(ref)) {
                res.error = OpError{
                    "inline_base64_rejected",
                    "Inline data: base64 pixel URLs are forbidden in setLayerBlobRef; use ntlayer:<sha256>"};
                return res;
            }
            if (!isValidSketchBlobRef(ref)) {
                res.error = OpError{"invalid_blob_ref", "blobRef must match ntlayer:<64 lowercase hex sha256>"};
                return res;
            }
        }
        if (op.contains("contentBounds") && !op["contentBounds"].is_null() &&
            !validateBoundsObject(op["contentBounds"], res.error)) {
            return res;
        }
        const auto ids = collectLayerIds(layers);
        const auto idx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
        if (!idx.has_value()) {
            return res;
        }
        const Ordered before = layers[*idx];
        layers[*idx]["blobRef"] = refVal;
        if (layers[*idx].contains("data") && !layers[*idx]["data"].is_null()) {
            layers[*idx]["data"] = nullptr;
        }
        if (op.contains("contentBounds")) {
            layers[*idx]["contentBounds"] = op["contentBounds"];
        }
        res.ok = true;
        res.changed = (layers[*idx] != before);
        return res;
    }

    if (opName == "reorderLayers") {
        if (!op.contains("orderedLayerIds") || !op["orderedLayerIds"].is_array()) {
            res.error = OpError{"invalid_argument", "reorderLayers requires 'orderedLayerIds' array"};
            return res;
        }
        const auto ids = collectLayerIds(layers);
        const Ordered& reqIds = op["orderedLayerIds"];
        if (reqIds.size() != ids.size()) {
            res.error = OpError{"invalid_argument", "orderedLayerIds must list every layer exactly once"};
            return res;
        }
        std::vector<std::size_t> perm;
        perm.reserve(ids.size());
        std::unordered_set<std::size_t> seen;
        for (const auto& item : reqIds) {
            if (!item.is_string()) {
                res.error = OpError{"invalid_argument", "orderedLayerIds entries must be strings"};
                return res;
            }
            const auto idx = resolveIdIndex(ids, item.get<std::string>(), res.error, "Layer");
            if (!idx.has_value()) {
                return res;
            }
            if (!seen.insert(*idx).second) {
                res.error = OpError{"invalid_argument", "orderedLayerIds contains duplicate layer ID"};
                return res;
            }
            perm.push_back(*idx);
        }
        Ordered nextLayers = Ordered::array();
        for (std::size_t idx : perm) {
            nextLayers.push_back(layers[idx]);
        }
        const bool changed = (nextLayers != layers);
        layers = std::move(nextLayers);
        res.ok = true;
        res.changed = changed;
        return res;
    }

    if (opName == "moveLayer") {
        if (!op.contains("layerId") || !op["layerId"].is_string() || !op.contains("parentId")) {
            res.error = OpError{"invalid_argument", "moveLayer requires 'layerId' and 'parentId'"};
            return res;
        }
        const auto ids = collectLayerIds(layers);
        const auto idx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
        if (!idx.has_value()) {
            return res;
        }
        Ordered nextParent = nullptr;
        if (!op["parentId"].is_null()) {
            if (!op["parentId"].is_string()) {
                res.error = OpError{"invalid_argument", "moveLayer parentId must be string or null"};
                return res;
            }
            const auto pIdx = resolveIdIndex(ids, op["parentId"].get<std::string>(), res.error, "Parent layer");
            if (!pIdx.has_value()) {
                return res;
            }
            if (createsParentCycle(layers, ids[*idx], ids[*pIdx])) {
                res.error = OpError{"invalid_argument", "moveLayer would create a parent cycle"};
                return res;
            }
            nextParent = ids[*pIdx];
        }
        const Ordered beforeLayers = layers;
        Ordered moved = layers[*idx];
        moved["parentId"] = nextParent;
        if (op.contains("index")) {
            std::size_t toIdx = 0;
            if (!isNonNegativeIntJson(op["index"], toIdx) || toIdx >= layers.size()) {
                res.error = OpError{"invalid_argument", "moveLayer index out of bounds"};
                return res;
            }
            layers.erase(layers.begin() + static_cast<std::ptrdiff_t>(*idx));
            layers.insert(layers.begin() + static_cast<std::ptrdiff_t>(toIdx), std::move(moved));
        } else {
            layers[*idx] = std::move(moved);
        }
        res.ok = true;
        res.changed = (layers != beforeLayers);
        return res;
    }

    if (opName == "setActiveLayer") {
        if (!op.contains("layerId")) {
            res.error = OpError{"invalid_argument", "setActiveLayer requires 'layerId'"};
            return res;
        }
        std::string nextId;
        if (!op["layerId"].is_null()) {
            if (!op["layerId"].is_string()) {
                res.error = OpError{"invalid_argument", "setActiveLayer layerId must be string or null"};
                return res;
            }
            const auto ids = collectLayerIds(layers);
            const auto idx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
            if (!idx.has_value()) {
                return res;
            }
            nextId = ids[*idx];
        }
        const std::string prev = root.value("activeLayerId", std::string{});
        root["activeLayerId"] = nextId;
        res.ok = true;
        res.changed = (nextId != prev);
        return res;
    }

    if (opName == "setMaskLayer") {
        if (!op.contains("layerId")) {
            res.error = OpError{"invalid_argument", "setMaskLayer requires 'layerId'"};
            return res;
        }
        Ordered nextMask = nullptr;
        if (!op["layerId"].is_null()) {
            if (!op["layerId"].is_string()) {
                res.error = OpError{"invalid_argument", "setMaskLayer layerId must be string or null"};
                return res;
            }
            const auto ids = collectLayerIds(layers);
            const auto idx = resolveIdIndex(ids, op["layerId"].get<std::string>(), res.error, "Layer");
            if (!idx.has_value()) {
                return res;
            }
            nextMask = ids[*idx];
        }
        const Ordered prev = root.contains("maskLayerId") ? root["maskLayerId"] : Ordered(nullptr);
        root["maskLayerId"] = nextMask;
        res.ok = true;
        res.changed = (nextMask != prev);
        return res;
    }

    if (opName == "setCanvas") {
        Ordered& canvas = root["canvas"];
        const Ordered beforeCanvas = canvas;
        if (op.contains("width")) {
            if (!isFiniteJsonNumber(op["width"]) || op["width"].get<double>() <= 0.0) {
                res.error = OpError{"invalid_argument", "setCanvas width must be a positive finite number"};
                return res;
            }
            canvas["width"] = op["width"];
        }
        if (op.contains("height")) {
            if (!isFiniteJsonNumber(op["height"]) || op["height"].get<double>() <= 0.0) {
                res.error = OpError{"invalid_argument", "setCanvas height must be a positive finite number"};
                return res;
            }
            canvas["height"] = op["height"];
        }
        if (op.contains("backgroundColor")) {
            if (!op["backgroundColor"].is_string()) {
                res.error = OpError{"invalid_argument", "setCanvas backgroundColor must be a string"};
                return res;
            }
            canvas["backgroundColor"] = op["backgroundColor"];
        }
        res.ok = true;
        res.changed = (canvas != beforeCanvas);
        return res;
    }

    if (opName == "upsertLayerBinding") {
        if (!op.contains("binding") || !op["binding"].is_object() ||
            !op["binding"].contains("layerId") || !op["binding"]["layerId"].is_string() ||
            op["binding"]["layerId"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "upsertLayerBinding requires 'binding' object with string 'layerId'"};
            return res;
        }
        Ordered binding = op["binding"];
        if (!validateNoInlineBase64Value(binding, res.error)) {
            return res;
        }
        const auto layerIds = collectLayerIds(layers);
        OpError resolveErr;
        const auto resolved = resolveIdIndex(layerIds, binding["layerId"].get<std::string>(), resolveErr, "Layer");
        if (!resolved.has_value()) {
            res.error = std::move(resolveErr);
            return res;
        }
        binding["layerId"] = layerIds[*resolved];
        const std::string targetLayerId = binding["layerId"].get<std::string>();
        Ordered& bindings = bindingsArray(doc, wrapped);
        const Ordered before = bindings;
        bool replaced = false;
        for (auto& existing : bindings) {
            if (existing.is_object() && existing.value("layerId", std::string{}) == targetLayerId) {
                existing = binding;
                replaced = true;
                break;
            }
        }
        if (!replaced) {
            bindings.push_back(std::move(binding));
        }
        res.ok = true;
        res.changed = (bindings != before);
        return res;
    }

    if (opName == "removeLayerBinding") {
        if (!op.contains("layerId") || !op["layerId"].is_string()) {
            res.error = OpError{"invalid_argument", "removeLayerBinding requires string 'layerId'"};
            return res;
        }
        Ordered& bindings = bindingsArray(doc, wrapped);
        std::vector<std::string> bindingIds;
        bindingIds.reserve(bindings.size());
        for (const auto& b : bindings) {
            bindingIds.push_back(b.is_object() ? b.value("layerId", std::string{}) : std::string{});
        }
        const auto idx = resolveIdIndex(bindingIds, op["layerId"].get<std::string>(), res.error, "Layer binding");
        if (!idx.has_value()) {
            return res;
        }
        bindings.erase(bindings.begin() + static_cast<std::ptrdiff_t>(*idx));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "setSketchSetup") {
        if (!op.contains("setup")) {
            res.error = OpError{"invalid_argument", "setSketchSetup requires 'setup' (object or null)"};
            return res;
        }
        const bool hadSetup = root.contains("setup");
        const Ordered prev = hadSetup ? root["setup"] : Ordered(nullptr);
        if (op["setup"].is_null()) {
            root.erase("setup");
            res.ok = true;
            res.changed = hadSetup;
            return res;
        }
        if (!op["setup"].is_object()) {
            res.error = OpError{"invalid_argument", "setSketchSetup setup must be an object or null"};
            return res;
        }
        if (!validateSketchSetup(op["setup"], res.error)) {
            return res;
        }
        root["setup"] = op["setup"];
        res.ok = true;
        res.changed = (!hadSetup || prev != root["setup"]);
        return res;
    }

    if (opName == "replaceSketch") {
        if (!op.contains("document") || !op["document"].is_object()) {
            res.error = OpError{"invalid_argument", "replaceSketch requires 'document' object"};
            return res;
        }
        Ordered nextDoc;
        bool nextWrapped = wrapped;
        if (!initSketchDocument(op["document"], nextDoc, nextWrapped, res.error)) {
            return res;
        }
        // Keep caller's envelope shape if document was bare while wrapped_ is true.
        if (wrapped && !nextWrapped) {
            Ordered wrappedDoc = doc;
            wrappedDoc["sketch"] = nextDoc;
            if (nextDoc.contains("layerBindings") && nextDoc["layerBindings"].is_array()) {
                wrappedDoc["layerBindings"] = nextDoc["layerBindings"];
                wrappedDoc["sketch"].erase("layerBindings");
            }
            nextDoc = std::move(wrappedDoc);
        } else if (!wrapped && nextWrapped) {
            nextDoc = nextDoc["sketch"];
        }
        const bool changed = (nextDoc != doc);
        doc = std::move(nextDoc);
        res.ok = true;
        res.changed = changed;
        return res;
    }

    res.error = OpError{"unknown_op", "Unsupported sketch op: " + opName};
    return res;
}

Ordered computeSketchDelta(const Ordered& before, const Ordered& after, bool wrapped) {
    Ordered delta = Ordered::object();
    delta["kind"] = "image_document";

    const Ordered& bRoot = sketchRootConst(before, wrapped);
    const Ordered& aRoot = sketchRootConst(after, wrapped);

    // Layers diff
    const Ordered emptyArr = Ordered::array();
    const Ordered& bLayers = (bRoot.contains("layers") && bRoot["layers"].is_array()) ? bRoot["layers"] : emptyArr;
    const Ordered& aLayers = (aRoot.contains("layers") && aRoot["layers"].is_array()) ? aRoot["layers"] : emptyArr;

    std::unordered_map<std::string, const Ordered*> bMap;
    std::vector<std::string> bOrder;
    for (const auto& l : bLayers) {
        const std::string id = l.value("id", std::string{});
        bMap[id] = &l;
        bOrder.push_back(id);
    }
    std::unordered_map<std::string, const Ordered*> aMap;
    std::vector<std::string> aOrder;
    for (const auto& l : aLayers) {
        const std::string id = l.value("id", std::string{});
        aMap[id] = &l;
        aOrder.push_back(id);
    }

    Ordered removed = Ordered::array();
    Ordered upserted = Ordered::array();
    for (const auto& id : bOrder) {
        if (!aMap.contains(id)) {
            removed.push_back(id);
        }
    }
    for (const auto& l : aLayers) {
        const std::string id = l.value("id", std::string{});
        auto it = bMap.find(id);
        if (it == bMap.end() || *(it->second) != l) {
            upserted.push_back(l);
        }
    }
    if (!removed.empty() || !upserted.empty() || bOrder != aOrder) {
        Ordered layersDelta = Ordered::object();
        if (!removed.empty()) {
            layersDelta["removed"] = std::move(removed);
        }
        if (!upserted.empty()) {
            layersDelta["upserted"] = std::move(upserted);
        }
        if (bOrder != aOrder) {
            Ordered orderArr = Ordered::array();
            for (const auto& id : aOrder) {
                orderArr.push_back(id);
            }
            layersDelta["order"] = std::move(orderArr);
        }
        delta["layers"] = std::move(layersDelta);
    }

    // Bindings diff
    const Ordered* bBindPtr = bindingsArrayConst(before);
    const Ordered* aBindPtr = bindingsArrayConst(after);
    const Ordered& bBinds = bBindPtr != nullptr ? *bBindPtr : emptyArr;
    const Ordered& aBinds = aBindPtr != nullptr ? *aBindPtr : emptyArr;
    if (bBinds != aBinds) {
        std::unordered_map<std::string, const Ordered*> bBMap;
        std::vector<std::string> bBOrder;
        bBOrder.reserve(bBinds.size());
        for (const auto& b : bBinds) {
            const std::string id = b.value("layerId", std::string{});
            bBMap[id] = &b;
            bBOrder.push_back(id);
        }
        std::unordered_set<std::string> aBIds;
        std::vector<std::string> aBOrder;
        aBOrder.reserve(aBinds.size());
        Ordered bRemoved = Ordered::array();
        Ordered bUpserted = Ordered::array();
        for (const auto& b : aBinds) {
            const std::string id = b.value("layerId", std::string{});
            aBIds.insert(id);
            aBOrder.push_back(id);
            auto it = bBMap.find(id);
            if (it == bBMap.end() || *(it->second) != b) {
                bUpserted.push_back(b);
            }
        }
        for (const auto& id : bBOrder) {
            if (!aBIds.contains(id)) {
                bRemoved.push_back(id);
            }
        }
        Ordered bindsDelta = Ordered::object();
        if (!bRemoved.empty()) {
            bindsDelta["removed"] = std::move(bRemoved);
        }
        if (!bUpserted.empty()) {
            bindsDelta["upserted"] = std::move(bUpserted);
        }
        if (bBOrder != aBOrder) {
            Ordered orderArr = Ordered::array();
            for (const auto& id : aBOrder) {
                orderArr.push_back(id);
            }
            bindsDelta["order"] = std::move(orderArr);
        }
        delta["bindings"] = std::move(bindsDelta);
    }

    // Canvas diff (encodes added/changed fields, removed fields via unset, and presence changes)
    const bool bHasCanvas = bRoot.contains("canvas");
    const bool aHasCanvas = aRoot.contains("canvas");
    if (bHasCanvas != aHasCanvas) {
        Ordered cDelta = Ordered::object();
        cDelta["replaced"] = true;
        cDelta["canvas"] = aHasCanvas ? aRoot["canvas"] : Ordered(nullptr);
        delta["canvas"] = std::move(cDelta);
    } else if (bHasCanvas && aHasCanvas && bRoot["canvas"] != aRoot["canvas"]) {
        if (!bRoot["canvas"].is_object() || !aRoot["canvas"].is_object()) {
            Ordered cDelta = Ordered::object();
            cDelta["replaced"] = true;
            cDelta["canvas"] = aRoot["canvas"];
            delta["canvas"] = std::move(cDelta);
        } else {
            Ordered cDelta = Ordered::object();
            for (const auto& [k, v] : aRoot["canvas"].items()) {
                if (!bRoot["canvas"].contains(k) || bRoot["canvas"][k] != v) {
                    cDelta[k] = v;
                }
            }
            Ordered unset = Ordered::array();
            for (const auto& [k, v] : bRoot["canvas"].items()) {
                if (!aRoot["canvas"].contains(k)) {
                    unset.push_back(k);
                }
            }
            if (!unset.empty()) {
                cDelta["unset"] = std::move(unset);
            }
            if (!cDelta.empty()) {
                delta["canvas"] = std::move(cDelta);
            }
        }
    }

    // Meta diff (activeLayerId, maskLayerId, setup, version, etc.)
    Ordered metaSet = Ordered::object();
    Ordered metaUnset = Ordered::array();
    for (const auto& [k, v] : aRoot.items()) {
        if (k == "layers" || k == "canvas" || k == "layerBindings") {
            continue;
        }
        if (!bRoot.contains(k) || bRoot[k] != v) {
            metaSet[k] = v;
        }
    }
    for (const auto& [k, v] : bRoot.items()) {
        if (k == "layers" || k == "canvas" || k == "layerBindings") {
            continue;
        }
        if (!aRoot.contains(k)) {
            metaUnset.push_back(k);
        }
    }
    if (!metaSet.empty() || !metaUnset.empty()) {
        Ordered meta = Ordered::object();
        meta["set"] = std::move(metaSet);
        meta["unset"] = std::move(metaUnset);
        delta["meta"] = std::move(meta);
    }

    return delta;
}

bool applySketchDelta(Ordered& doc, bool wrapped, const Ordered& delta, OpError& err) {
    if (!delta.is_object() || delta.value("kind", std::string{}) != "image_document") {
        err = OpError{"invalid_delta", "Expected sketch delta with kind 'image_document'"};
        return false;
    }
    if (!validateNoInlineBase64Value(delta, err)) {
        return false;
    }
    Ordered& root = sketchRoot(doc, wrapped);
    ensureSketchStructure(root);

    if (delta.contains("layers")) {
        if (!delta["layers"].is_object()) {
            err = OpError{"invalid_delta", "sketch layers delta must be an object"};
            return false;
        }
        const Ordered& ld = delta["layers"];
        Ordered& layers = root["layers"];
        if (ld.contains("removed")) {
            if (!ld["removed"].is_array()) {
                err = OpError{"invalid_delta", "sketch layers.removed must be an array"};
                return false;
            }
            std::unordered_set<std::string> rm;
            for (const auto& id : ld["removed"]) {
                if (!id.is_string()) {
                    err = OpError{"invalid_delta", "sketch layers.removed entries must be strings"};
                    return false;
                }
                rm.insert(id.get<std::string>());
            }
            Ordered kept = Ordered::array();
            for (auto& l : layers) {
                if (!rm.contains(l.value("id", std::string{}))) {
                    kept.push_back(std::move(l));
                }
            }
            layers = std::move(kept);
        }
        if (ld.contains("upserted")) {
            if (!ld["upserted"].is_array()) {
                err = OpError{"invalid_delta", "sketch layers.upserted must be an array"};
                return false;
            }
            for (const auto& u : ld["upserted"]) {
                if (!u.is_object() || !u.contains("id") || !u["id"].is_string() ||
                    u["id"].get<std::string>().empty()) {
                    err = OpError{"invalid_delta", "sketch layers.upserted entries must have non-empty string 'id'"};
                    return false;
                }
                if (!validateLayerFields(u, false, err)) {
                    return false;
                }
                const std::string id = u["id"].get<std::string>();
                bool found = false;
                for (auto& existing : layers) {
                    if (existing.value("id", std::string{}) == id) {
                        existing = u;
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    layers.push_back(u);
                }
            }
        }
        if (ld.contains("order")) {
            if (!reorderArrayDeterministically(
                    layers,
                    ld["order"],
                    [](const Ordered& l) { return l.is_object() ? l.value("id", std::string{}) : std::string{}; },
                    err,
                    "sketch layers")) {
                return false;
            }
        }
    }

    if (delta.contains("bindings")) {
        if (!delta["bindings"].is_object()) {
            err = OpError{"invalid_delta", "sketch bindings delta must be an object"};
            return false;
        }
        const Ordered& bd = delta["bindings"];
        Ordered& binds = bindingsArray(doc, wrapped);
        if (bd.contains("removed")) {
            if (!bd["removed"].is_array()) {
                err = OpError{"invalid_delta", "sketch bindings.removed must be an array"};
                return false;
            }
            std::unordered_set<std::string> rm;
            for (const auto& id : bd["removed"]) {
                if (!id.is_string()) {
                    err = OpError{"invalid_delta", "sketch bindings.removed entries must be strings"};
                    return false;
                }
                rm.insert(id.get<std::string>());
            }
            Ordered kept = Ordered::array();
            for (auto& b : binds) {
                if (!rm.contains(b.value("layerId", std::string{}))) {
                    kept.push_back(std::move(b));
                }
            }
            binds = std::move(kept);
        }
        if (bd.contains("upserted")) {
            if (!bd["upserted"].is_array()) {
                err = OpError{"invalid_delta", "sketch bindings.upserted must be an array"};
                return false;
            }
            for (const auto& u : bd["upserted"]) {
                if (!u.is_object() || !u.contains("layerId") || !u["layerId"].is_string() ||
                    u["layerId"].get<std::string>().empty()) {
                    err = OpError{"invalid_delta", "sketch bindings.upserted entries must have non-empty string 'layerId'"};
                    return false;
                }
                const std::string id = u["layerId"].get<std::string>();
                bool found = false;
                for (auto& existing : binds) {
                    if (existing.value("layerId", std::string{}) == id) {
                        existing = u;
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    binds.push_back(u);
                }
            }
        }
        if (bd.contains("order")) {
            if (!reorderArrayDeterministically(
                    binds,
                    bd["order"],
                    [](const Ordered& b) { return b.is_object() ? b.value("layerId", std::string{}) : std::string{}; },
                    err,
                    "sketch bindings")) {
                return false;
            }
        }
    }

    if (delta.contains("canvas")) {
        if (!delta["canvas"].is_object()) {
            err = OpError{"invalid_delta", "sketch canvas delta must be an object"};
            return false;
        }
        const Ordered& cd = delta["canvas"];
        if (cd.contains("replaced") && !cd["replaced"].is_boolean()) {
            err = OpError{"invalid_delta", "sketch canvas delta 'replaced' must be boolean"};
            return false;
        }
        if (cd.value("replaced", false)) {
            if (!cd.contains("canvas")) {
                err = OpError{"invalid_delta", "Replacement sketch canvas delta requires 'canvas'"};
                return false;
            }
            if (cd["canvas"].is_null()) {
                root.erase("canvas");
            } else {
                if (!validateCanvasObject(cd["canvas"], err)) {
                    return false;
                }
                root["canvas"] = cd["canvas"];
            }
        } else {
            if (!root.contains("canvas") || !root["canvas"].is_object()) {
                root["canvas"] = Ordered::object();
            }
            Ordered nextCanvas = root["canvas"];
            if (cd.contains("unset")) {
                if (!cd["unset"].is_array()) {
                    err = OpError{"invalid_delta", "sketch canvas.unset must be an array"};
                    return false;
                }
                for (const auto& k : cd["unset"]) {
                    if (!k.is_string()) {
                        err = OpError{"invalid_delta", "sketch canvas.unset entries must be strings"};
                        return false;
                    }
                    nextCanvas.erase(k.get<std::string>());
                }
            }
            for (const auto& [k, v] : cd.items()) {
                if (k == "unset" || k == "replaced") {
                    continue;
                }
                nextCanvas[k] = v;
            }
            if (!validateCanvasObject(nextCanvas, err)) {
                return false;
            }
            root["canvas"] = std::move(nextCanvas);
        }
    }

    if (delta.contains("meta") && delta["meta"].is_object()) {
        const Ordered& meta = delta["meta"];
        if (meta.contains("set") && meta["set"].is_object()) {
            for (const auto& [k, v] : meta["set"].items()) {
                if (k == "setup" && !validateSketchSetup(v, err)) {
                    return false;
                }
                root[k] = v;
            }
        }
        if (meta.contains("unset") && meta["unset"].is_array()) {
            for (const auto& k : meta["unset"]) {
                if (k.is_string()) {
                    root.erase(k.get<std::string>());
                }
            }
        }
    }

    return true;
}

} // namespace nodetool::document_cores::extras::detail
