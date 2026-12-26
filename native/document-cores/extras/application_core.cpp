#include "extras/extras_internal.h"

#include <unordered_map>
#include <unordered_set>

namespace nodetool::document_cores::extras::detail {

namespace {

void ensureApplicationStructure(Ordered& doc) {
    if (!doc.contains("schemaVersion")) {
        doc["schemaVersion"] = 4;
    }
    if (!doc.contains("ui") || !doc["ui"].is_object()) {
        Ordered ui = Ordered::object();
        Ordered root = Ordered::object();
        root["props"] = Ordered::object();
        ui["root"] = std::move(root);
        ui["content"] = Ordered::array();
        ui["zones"] = Ordered::object();
        doc["ui"] = std::move(ui);
    } else {
        if (!doc["ui"].contains("root") || !doc["ui"]["root"].is_object()) {
            Ordered root = Ordered::object();
            root["props"] = Ordered::object();
            doc["ui"]["root"] = std::move(root);
        }
        if (!doc["ui"].contains("content") || !doc["ui"]["content"].is_array()) {
            doc["ui"]["content"] = Ordered::array();
        }
    }
    if (!doc.contains("operations") || !doc["operations"].is_array()) {
        doc["operations"] = Ordered::array();
    }
    if (!doc.contains("resources") || !doc["resources"].is_array()) {
        doc["resources"] = Ordered::array();
    }
    if (!doc.contains("variables") || !doc["variables"].is_array()) {
        doc["variables"] = Ordered::array();
    }
}

std::vector<std::string> collectItemIds(const Ordered& arr) {
    std::vector<std::string> ids;
    ids.reserve(arr.size());
    for (const auto& item : arr) {
        ids.push_back(item.is_object() ? item.value("id", std::string{}) : std::string{});
    }
    return ids;
}

std::string uiNodeId(const Ordered& node) {
    if (!node.is_object() || !node.contains("props") || !node["props"].is_object()) {
        return {};
    }
    return node["props"].value("id", std::string{});
}

bool isValidResourceKind(std::string_view k) noexcept {
    return k == "asset" || k == "timeline" || k == "storyboard" || k == "sketch";
}

Ordered* getZoneArray(Ordered& ui, const std::optional<std::string>& zone, bool createIfMissing) {
    if (!zone.has_value() || zone->empty()) {
        return &ui["content"];
    }
    if (!ui.contains("zones") || !ui["zones"].is_object()) {
        if (!createIfMissing) {
            return nullptr;
        }
        ui["zones"] = Ordered::object();
    }
    Ordered& zones = ui["zones"];
    auto it = zones.find(*zone);
    if (it == zones.end()) {
        if (!createIfMissing) {
            return nullptr;
        }
        zones[*zone] = Ordered::array();
        return &zones[*zone];
    }
    if (!it->is_array()) {
        if (!createIfMissing) {
            return nullptr;
        }
        *it = Ordered::array();
    }
    return &(*it);
}

void diffIdArray(
    const Ordered& beforeArr,
    const Ordered& afterArr,
    Ordered& delta,
    std::string_view fieldName) {
    if (beforeArr == afterArr) {
        return;
    }
    std::unordered_map<std::string, const Ordered*> bMap;
    for (const auto& item : beforeArr) {
        bMap[item.value("id", std::string{})] = &item;
    }
    std::unordered_set<std::string> aIds;
    Ordered removed = Ordered::array();
    Ordered upserted = Ordered::array();
    for (const auto& item : afterArr) {
        const std::string id = item.value("id", std::string{});
        aIds.insert(id);
        auto it = bMap.find(id);
        if (it == bMap.end() || *(it->second) != item) {
            upserted.push_back(item);
        }
    }
    for (const auto& item : beforeArr) {
        const std::string id = item.value("id", std::string{});
        if (!aIds.contains(id)) {
            removed.push_back(id);
        }
    }
    Ordered section = Ordered::object();
    if (!removed.empty()) {
        section["removed"] = std::move(removed);
    }
    if (!upserted.empty()) {
        section["upserted"] = std::move(upserted);
    }
    delta[std::string(fieldName)] = std::move(section);
}

void applyIdArrayDelta(Ordered& arr, const Ordered& section) {
    if (section.contains("removed") && section["removed"].is_array()) {
        std::unordered_set<std::string> rm;
        for (const auto& id : section["removed"]) {
            if (id.is_string()) {
                rm.insert(id.get<std::string>());
            }
        }
        Ordered kept = Ordered::array();
        for (auto& item : arr) {
            if (!rm.contains(item.value("id", std::string{}))) {
                kept.push_back(std::move(item));
            }
        }
        arr = std::move(kept);
    }
    if (section.contains("upserted") && section["upserted"].is_array()) {
        for (const auto& u : section["upserted"]) {
            if (!u.is_object() || !u.contains("id") || !u["id"].is_string()) {
                continue;
            }
            const std::string id = u["id"].get<std::string>();
            bool found = false;
            for (auto& existing : arr) {
                if (existing.value("id", std::string{}) == id) {
                    existing = u;
                    found = true;
                    break;
                }
            }
            if (!found) {
                arr.push_back(u);
            }
        }
    }
}

} // namespace

Ordered makeDefaultApplicationDocument() {
    Ordered doc = Ordered::object();
    doc["schemaVersion"] = 4;
    Ordered ui = Ordered::object();
    Ordered root = Ordered::object();
    root["props"] = Ordered::object();
    ui["root"] = std::move(root);
    ui["content"] = Ordered::array();
    ui["zones"] = Ordered::object();
    doc["ui"] = std::move(ui);
    doc["operations"] = Ordered::array();
    doc["resources"] = Ordered::array();
    doc["variables"] = Ordered::array();
    return doc;
}

bool initApplicationDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err) {
    if (!parsed.is_object()) {
        err = OpError{"invalid_document", "Application document must be a JSON object"};
        return false;
    }
    outWrapped = false;
    outDoc = parsed;
    ensureApplicationStructure(outDoc);
    return true;
}

SingleOpResult executeApplicationOp(
    Ordered& doc,
    bool /*wrapped*/,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    SingleOpResult res;
    if (!op.is_object() || !op.contains("op") || !op["op"].is_string()) {
        res.error = OpError{"invalid_op", "Application op must be an object with string 'op'"};
        return res;
    }
    ensureApplicationStructure(doc);
    const std::string opName = op["op"].get<std::string>();

    if (opName == "addOperation") {
        if (!op.contains("operation") || !op["operation"].is_object()) {
            res.error = OpError{"invalid_argument", "addOperation requires 'operation' object"};
            return res;
        }
        Ordered item = op["operation"];
        if (!item.contains("workflowId") || !item["workflowId"].is_string()) {
            res.error = OpError{"invalid_argument", "addOperation requires string operation.workflowId"};
            return res;
        }
        if (!item.contains("name")) {
            item["name"] = "";
        }
        if (!item.contains("inputs")) {
            item["inputs"] = Ordered::object();
        }
        if (!item.contains("outputs")) {
            item["outputs"] = Ordered::object();
        }
        if (!item.contains("policy")) {
            item["policy"] = "replace";
        }
        std::string id;
        if (item.contains("id") && item["id"].is_string() && !item["id"].get<std::string>().empty()) {
            id = item["id"].get<std::string>();
        } else {
            id = mintDeterministicId(idSeed, batchOpIndex, 0U);
            item["id"] = id;
            res.idMap["operation"] = id;
        }
        const auto ids = collectItemIds(doc["operations"]);
        for (const auto& existing : ids) {
            if (existing == id) {
                res.error = OpError{"duplicate_id", "Operation already exists: " + id};
                return res;
            }
        }
        doc["operations"].push_back(std::move(item));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "updateOperation") {
        if (!op.contains("operationId") || !op["operationId"].is_string() ||
            !op.contains("patch") || !op["patch"].is_object()) {
            res.error = OpError{"invalid_argument", "updateOperation requires 'operationId' and 'patch'"};
            return res;
        }
        const auto ids = collectItemIds(doc["operations"]);
        const auto idx = resolveIdIndex(ids, op["operationId"].get<std::string>(), res.error, "Operation");
        if (!idx.has_value()) {
            return res;
        }
        Ordered& target = doc["operations"][*idx];
        const Ordered before = target;
        for (const auto& [k, v] : op["patch"].items()) {
            if (k != "id") {
                target[k] = v;
            }
        }
        res.ok = true;
        res.changed = (target != before);
        return res;
    }

    if (opName == "removeOperation") {
        if (!op.contains("operationId") || !op["operationId"].is_string()) {
            res.error = OpError{"invalid_argument", "removeOperation requires string 'operationId'"};
            return res;
        }
        const auto ids = collectItemIds(doc["operations"]);
        const auto idx = resolveIdIndex(ids, op["operationId"].get<std::string>(), res.error, "Operation");
        if (!idx.has_value()) {
            return res;
        }
        doc["operations"].erase(doc["operations"].begin() + static_cast<std::ptrdiff_t>(*idx));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "addVariable") {
        if (!op.contains("variable") || !op["variable"].is_object()) {
            res.error = OpError{"invalid_argument", "addVariable requires 'variable' object"};
            return res;
        }
        Ordered item = op["variable"];
        if (!item.contains("name")) {
            item["name"] = "";
        }
        if (!item.contains("scope")) {
            item["scope"] = "instance";
        } else if (!item["scope"].is_string() ||
                   (item["scope"].get<std::string>() != "instance" &&
                    item["scope"].get<std::string>() != "user")) {
            res.error = OpError{"invalid_argument", "variable.scope must be 'instance' or 'user'"};
            return res;
        }
        if (!item.contains("persist")) {
            item["persist"] = false;
        } else if (!item["persist"].is_boolean()) {
            res.error = OpError{"invalid_argument", "variable.persist must be boolean"};
            return res;
        }
        std::string id;
        if (item.contains("id") && item["id"].is_string() && !item["id"].get<std::string>().empty()) {
            id = item["id"].get<std::string>();
        } else {
            id = mintDeterministicId(idSeed, batchOpIndex, 0U);
            item["id"] = id;
            res.idMap["variable"] = id;
        }
        const auto ids = collectItemIds(doc["variables"]);
        for (const auto& existing : ids) {
            if (existing == id) {
                res.error = OpError{"duplicate_id", "Variable already exists: " + id};
                return res;
            }
        }
        doc["variables"].push_back(std::move(item));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "updateVariable") {
        if (!op.contains("variableId") || !op["variableId"].is_string() ||
            !op.contains("patch") || !op["patch"].is_object()) {
            res.error = OpError{"invalid_argument", "updateVariable requires 'variableId' and 'patch'"};
            return res;
        }
        const auto ids = collectItemIds(doc["variables"]);
        const auto idx = resolveIdIndex(ids, op["variableId"].get<std::string>(), res.error, "Variable");
        if (!idx.has_value()) {
            return res;
        }
        Ordered& target = doc["variables"][*idx];
        const Ordered before = target;
        for (const auto& [k, v] : op["patch"].items()) {
            if (k != "id") {
                target[k] = v;
            }
        }
        res.ok = true;
        res.changed = (target != before);
        return res;
    }

    if (opName == "removeVariable") {
        if (!op.contains("variableId") || !op["variableId"].is_string()) {
            res.error = OpError{"invalid_argument", "removeVariable requires string 'variableId'"};
            return res;
        }
        const auto ids = collectItemIds(doc["variables"]);
        const auto idx = resolveIdIndex(ids, op["variableId"].get<std::string>(), res.error, "Variable");
        if (!idx.has_value()) {
            return res;
        }
        doc["variables"].erase(doc["variables"].begin() + static_cast<std::ptrdiff_t>(*idx));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "addResource") {
        if (!op.contains("resource") || !op["resource"].is_object()) {
            res.error = OpError{"invalid_argument", "addResource requires 'resource' object"};
            return res;
        }
        Ordered item = op["resource"];
        if (!item.contains("kind") || !item["kind"].is_string() ||
            !isValidResourceKind(item["kind"].get<std::string>())) {
            res.error = OpError{"invalid_argument", "resource.kind must be asset|timeline|storyboard|sketch"};
            return res;
        }
        if (!item.contains("scope") || !item["scope"].is_object()) {
            res.error = OpError{"invalid_argument", "resource.scope must be an object"};
            return res;
        }
        if (!item.contains("name")) {
            item["name"] = "";
        }
        if (!item.contains("operations")) {
            item["operations"] = Ordered::array({"read"});
        }
        std::string id;
        if (item.contains("id") && item["id"].is_string() && !item["id"].get<std::string>().empty()) {
            id = item["id"].get<std::string>();
        } else {
            id = mintDeterministicId(idSeed, batchOpIndex, 0U);
            item["id"] = id;
            res.idMap["resource"] = id;
        }
        const auto ids = collectItemIds(doc["resources"]);
        for (const auto& existing : ids) {
            if (existing == id) {
                res.error = OpError{"duplicate_id", "Resource already exists: " + id};
                return res;
            }
        }
        doc["resources"].push_back(std::move(item));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "updateResource") {
        if (!op.contains("resourceId") || !op["resourceId"].is_string() ||
            !op.contains("patch") || !op["patch"].is_object()) {
            res.error = OpError{"invalid_argument", "updateResource requires 'resourceId' and 'patch'"};
            return res;
        }
        const auto ids = collectItemIds(doc["resources"]);
        const auto idx = resolveIdIndex(ids, op["resourceId"].get<std::string>(), res.error, "Resource");
        if (!idx.has_value()) {
            return res;
        }
        Ordered& target = doc["resources"][*idx];
        const Ordered before = target;
        for (const auto& [k, v] : op["patch"].items()) {
            if (k != "id") {
                target[k] = v;
            }
        }
        res.ok = true;
        res.changed = (target != before);
        return res;
    }

    if (opName == "removeResource") {
        if (!op.contains("resourceId") || !op["resourceId"].is_string()) {
            res.error = OpError{"invalid_argument", "removeResource requires string 'resourceId'"};
            return res;
        }
        const auto ids = collectItemIds(doc["resources"]);
        const auto idx = resolveIdIndex(ids, op["resourceId"].get<std::string>(), res.error, "Resource");
        if (!idx.has_value()) {
            return res;
        }
        doc["resources"].erase(doc["resources"].begin() + static_cast<std::ptrdiff_t>(*idx));
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "setUiRootProps") {
        if (!op.contains("props") || !op["props"].is_object()) {
            res.error = OpError{"invalid_argument", "setUiRootProps requires object 'props'"};
            return res;
        }
        const Ordered before = doc["ui"]["root"].contains("props") ? doc["ui"]["root"]["props"] : Ordered::object();
        doc["ui"]["root"]["props"] = op["props"];
        res.ok = true;
        res.changed = (doc["ui"]["root"]["props"] != before);
        return res;
    }

    if (opName == "upsertUiNode") {
        if (!op.contains("node") || !op["node"].is_object() ||
            !op["node"].contains("type") || !op["node"]["type"].is_string() ||
            op["node"]["type"].get<std::string>().empty() ||
            uiNodeId(op["node"]).empty()) {
            res.error = OpError{"invalid_argument", "upsertUiNode requires node with non-empty type and props.id"};
            return res;
        }
        std::optional<std::string> zone;
        if (op.contains("zone") && op["zone"].is_string() && !op["zone"].get<std::string>().empty()) {
            zone = op["zone"].get<std::string>();
        }
        Ordered* list = getZoneArray(doc["ui"], zone, true);
        const std::string targetId = uiNodeId(op["node"]);
        const Ordered before = *list;

        std::optional<std::size_t> existingIdx;
        for (std::size_t i = 0; i < list->size(); ++i) {
            if (uiNodeId((*list)[i]) == targetId) {
                existingIdx = i;
                break;
            }
        }
        if (existingIdx.has_value()) {
            if (op.contains("index")) {
                std::size_t insertIdx = 0;
                if (!isNonNegativeIntJson(op["index"], insertIdx) || insertIdx >= list->size()) {
                    res.error = OpError{"invalid_argument", "upsertUiNode index out of bounds"};
                    return res;
                }
                list->erase(list->begin() + static_cast<std::ptrdiff_t>(*existingIdx));
                list->insert(list->begin() + static_cast<std::ptrdiff_t>(insertIdx), op["node"]);
            } else {
                (*list)[*existingIdx] = op["node"];
            }
        } else {
            std::size_t insertIdx = list->size();
            if (op.contains("index")) {
                if (!isNonNegativeIntJson(op["index"], insertIdx) || insertIdx > list->size()) {
                    res.error = OpError{"invalid_argument", "upsertUiNode index out of bounds"};
                    return res;
                }
            }
            list->insert(list->begin() + static_cast<std::ptrdiff_t>(insertIdx), op["node"]);
        }
        res.ok = true;
        res.changed = (*list != before);
        return res;
    }

    if (opName == "removeUiNode") {
        if (!op.contains("nodeId") || !op["nodeId"].is_string()) {
            res.error = OpError{"invalid_argument", "removeUiNode requires string 'nodeId'"};
            return res;
        }
        const std::string nodeId = op["nodeId"].get<std::string>();
        std::optional<std::string> zone;
        if (op.contains("zone") && op["zone"].is_string() && !op["zone"].get<std::string>().empty()) {
            zone = op["zone"].get<std::string>();
        }
        if (zone.has_value()) {
            Ordered* list = getZoneArray(doc["ui"], zone, false);
            if (list == nullptr) {
                res.error = OpError{"not_found", "UI zone not found: " + *zone};
                return res;
            }
            for (std::size_t i = 0; i < list->size(); ++i) {
                if (uiNodeId((*list)[i]) == nodeId) {
                    list->erase(list->begin() + static_cast<std::ptrdiff_t>(i));
                    res.ok = true;
                    res.changed = true;
                    return res;
                }
            }
            res.error = OpError{"not_found", "UI node not found: " + nodeId};
            return res;
        }
        // Search root content first, then zones.
        Ordered& content = doc["ui"]["content"];
        for (std::size_t i = 0; i < content.size(); ++i) {
            if (uiNodeId(content[i]) == nodeId) {
                content.erase(content.begin() + static_cast<std::ptrdiff_t>(i));
                res.ok = true;
                res.changed = true;
                return res;
            }
        }
        if (doc["ui"].contains("zones") && doc["ui"]["zones"].is_object()) {
            for (auto& [zk, zv] : doc["ui"]["zones"].items()) {
                if (!zv.is_array()) {
                    continue;
                }
                for (std::size_t i = 0; i < zv.size(); ++i) {
                    if (uiNodeId(zv[i]) == nodeId) {
                        zv.erase(zv.begin() + static_cast<std::ptrdiff_t>(i));
                        res.ok = true;
                        res.changed = true;
                        return res;
                    }
                }
            }
        }
        res.error = OpError{"not_found", "UI node not found: " + nodeId};
        return res;
    }

    if (opName == "moveUiNode") {
        if (!op.contains("nodeId") || !op["nodeId"].is_string() || !op.contains("toIndex")) {
            res.error = OpError{"invalid_argument", "moveUiNode requires 'nodeId' and 'toIndex'"};
            return res;
        }
        std::size_t toIndex = 0;
        if (!isNonNegativeIntJson(op["toIndex"], toIndex)) {
            res.error = OpError{"invalid_argument", "moveUiNode toIndex must be a non-negative integer"};
            return res;
        }
        const std::string nodeId = op["nodeId"].get<std::string>();
        std::optional<std::string> fromZone;
        if (op.contains("fromZone") && op["fromZone"].is_string() && !op["fromZone"].get<std::string>().empty()) {
            fromZone = op["fromZone"].get<std::string>();
        }
        std::optional<std::string> toZone;
        if (op.contains("toZone") && op["toZone"].is_string() && !op["toZone"].get<std::string>().empty()) {
            toZone = op["toZone"].get<std::string>();
        }
        Ordered* srcList = getZoneArray(doc["ui"], fromZone, false);
        if (srcList == nullptr) {
            res.error = OpError{"not_found", "Source UI zone not found"};
            return res;
        }
        std::optional<std::size_t> srcIdx;
        for (std::size_t i = 0; i < srcList->size(); ++i) {
            if (uiNodeId((*srcList)[i]) == nodeId) {
                srcIdx = i;
                break;
            }
        }
        if (!srcIdx.has_value()) {
            res.error = OpError{"not_found", "UI node not found: " + nodeId};
            return res;
        }
        const Ordered beforeUi = doc["ui"];
        Ordered node = (*srcList)[*srcIdx];
        srcList->erase(srcList->begin() + static_cast<std::ptrdiff_t>(*srcIdx));
        Ordered* dstList = getZoneArray(doc["ui"], toZone, true);
        if (toIndex > dstList->size()) {
            // Restore before failing.
            doc["ui"] = beforeUi;
            res.error = OpError{"invalid_argument", "moveUiNode toIndex out of bounds"};
            return res;
        }
        dstList->insert(dstList->begin() + static_cast<std::ptrdiff_t>(toIndex), std::move(node));
        res.ok = true;
        res.changed = (doc["ui"] != beforeUi);
        return res;
    }

    if (opName == "replaceUi") {
        if (!op.contains("ui") || !op["ui"].is_object() ||
            !op["ui"].contains("root") || !op["ui"]["root"].is_object() ||
            !op["ui"].contains("content") || !op["ui"]["content"].is_array()) {
            res.error = OpError{"invalid_argument", "replaceUi requires ui object with root and content array"};
            return res;
        }
        const bool changed = (doc["ui"] != op["ui"]);
        doc["ui"] = op["ui"];
        res.ok = true;
        res.changed = changed;
        return res;
    }

    if (opName == "setAppMeta") {
        const Ordered before = doc;
        if (op.contains("name")) {
            if (!op["name"].is_string()) {
                res.error = OpError{"invalid_argument", "setAppMeta name must be string"};
                return res;
            }
            doc["name"] = op["name"];
        }
        if (op.contains("description")) {
            if (!op["description"].is_string()) {
                res.error = OpError{"invalid_argument", "setAppMeta description must be string"};
                return res;
            }
            doc["description"] = op["description"];
        }
        if (op.contains("theme")) {
            if (op["theme"].is_null()) {
                doc.erase("theme");
            } else if (op["theme"].is_object() && op["theme"].contains("id") && op["theme"]["id"].is_string()) {
                doc["theme"] = op["theme"];
            } else {
                res.error = OpError{"invalid_argument", "setAppMeta theme must be {id} or null"};
                return res;
            }
        }
        if (op.contains("presentation")) {
            if (op["presentation"].is_null()) {
                doc.erase("presentation");
            } else if (op["presentation"].is_string() &&
                       (op["presentation"].get<std::string>() == "page" ||
                        op["presentation"].get<std::string>() == "chat")) {
                doc["presentation"] = op["presentation"];
            } else {
                res.error = OpError{"invalid_argument", "setAppMeta presentation must be 'page', 'chat', or null"};
                return res;
            }
        }
        if (op.contains("recipe")) {
            if (op["recipe"].is_null()) {
                doc.erase("recipe");
            } else if (op["recipe"].is_object()) {
                doc["recipe"] = op["recipe"];
                if (doc["schemaVersion"].is_number_integer() && doc["schemaVersion"].get<int>() < 5) {
                    doc["schemaVersion"] = 5;
                }
            } else {
                res.error = OpError{"invalid_argument", "setAppMeta recipe must be an object or null"};
                return res;
            }
        }
        res.ok = true;
        res.changed = (doc != before);
        return res;
    }

    if (opName == "replaceApplication") {
        if (!op.contains("document") || !op["document"].is_object()) {
            res.error = OpError{"invalid_argument", "replaceApplication requires 'document' object"};
            return res;
        }
        Ordered nextDoc = op["document"];
        ensureApplicationStructure(nextDoc);
        const bool changed = (nextDoc != doc);
        doc = std::move(nextDoc);
        res.ok = true;
        res.changed = changed;
        return res;
    }

    res.error = OpError{"unknown_op", "Unsupported application op: " + opName};
    return res;
}

Ordered computeApplicationDelta(const Ordered& before, const Ordered& after, bool /*wrapped*/) {
    Ordered delta = Ordered::object();
    delta["kind"] = "application";

    const Ordered emptyArr = Ordered::array();
    diffIdArray(
        before.contains("operations") ? before["operations"] : emptyArr,
        after.contains("operations") ? after["operations"] : emptyArr,
        delta,
        "operations");
    diffIdArray(
        before.contains("variables") ? before["variables"] : emptyArr,
        after.contains("variables") ? after["variables"] : emptyArr,
        delta,
        "variables");
    diffIdArray(
        before.contains("resources") ? before["resources"] : emptyArr,
        after.contains("resources") ? after["resources"] : emptyArr,
        delta,
        "resources");

    if (before.contains("ui") && after.contains("ui") && before["ui"] != after["ui"]) {
        Ordered uiDelta = Ordered::object();
        const bool onlyRootPropsChanged =
            before["ui"].contains("content") && after["ui"].contains("content") &&
            before["ui"]["content"] == after["ui"]["content"] &&
            (before["ui"].contains("zones") ? before["ui"]["zones"] : Ordered::object()) ==
                (after["ui"].contains("zones") ? after["ui"]["zones"] : Ordered::object());
        if (onlyRootPropsChanged && after["ui"].contains("root") && after["ui"]["root"].contains("props")) {
            uiDelta["rootProps"] = after["ui"]["root"]["props"];
        } else {
            uiDelta["replaced"] = true;
            uiDelta["ui"] = after["ui"];
        }
        delta["ui"] = std::move(uiDelta);
    }

    Ordered metaSet = Ordered::object();
    Ordered metaUnset = Ordered::array();
    for (const auto& [k, v] : after.items()) {
        if (k == "operations" || k == "variables" || k == "resources" || k == "ui") {
            continue;
        }
        if (!before.contains(k) || before[k] != v) {
            metaSet[k] = v;
        }
    }
    for (const auto& [k, v] : before.items()) {
        if (k == "operations" || k == "variables" || k == "resources" || k == "ui") {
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

    return delta;
}

bool applyApplicationDelta(Ordered& doc, bool /*wrapped*/, const Ordered& delta, OpError& err) {
    if (!delta.is_object() || delta.value("kind", std::string{}) != "application") {
        err = OpError{"invalid_delta", "Expected application delta with kind 'application'"};
        return false;
    }
    ensureApplicationStructure(doc);

    if (delta.contains("operations") && delta["operations"].is_object()) {
        applyIdArrayDelta(doc["operations"], delta["operations"]);
    }
    if (delta.contains("variables") && delta["variables"].is_object()) {
        applyIdArrayDelta(doc["variables"], delta["variables"]);
    }
    if (delta.contains("resources") && delta["resources"].is_object()) {
        applyIdArrayDelta(doc["resources"], delta["resources"]);
    }
    if (delta.contains("ui") && delta["ui"].is_object()) {
        const Ordered& uiDelta = delta["ui"];
        if (uiDelta.value("replaced", false) && uiDelta.contains("ui") && uiDelta["ui"].is_object()) {
            doc["ui"] = uiDelta["ui"];
        } else {
            if (uiDelta.contains("rootProps") && uiDelta["rootProps"].is_object()) {
                doc["ui"]["root"]["props"] = uiDelta["rootProps"];
            }
            if (uiDelta.contains("nodesRemoved") && uiDelta["nodesRemoved"].is_array()) {
                std::unordered_set<std::string> rm;
                for (const auto& id : uiDelta["nodesRemoved"]) {
                    if (id.is_string()) {
                        rm.insert(id.get<std::string>());
                    }
                }
                Ordered kept = Ordered::array();
                for (auto& n : doc["ui"]["content"]) {
                    if (!rm.contains(uiNodeId(n))) {
                        kept.push_back(std::move(n));
                    }
                }
                doc["ui"]["content"] = std::move(kept);
            }
            if (uiDelta.contains("nodesUpserted") && uiDelta["nodesUpserted"].is_array()) {
                for (const auto& n : uiDelta["nodesUpserted"]) {
                    const std::string id = uiNodeId(n);
                    bool found = false;
                    for (auto& existing : doc["ui"]["content"]) {
                        if (uiNodeId(existing) == id) {
                            existing = n;
                            found = true;
                            break;
                        }
                    }
                    if (!found) {
                        doc["ui"]["content"].push_back(n);
                    }
                }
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
