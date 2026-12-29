#include "extras/extras_internal.h"

#include <unordered_map>
#include <unordered_set>

namespace nodetool::document_cores::extras::detail {

namespace {

void ensureJsScriptStructure(Ordered& doc) {
    if (!doc.contains("schemaVersion")) {
        doc["schemaVersion"] = 1;
    }
    if (!doc.contains("description") || !doc["description"].is_string()) {
        doc["description"] = "";
    }
    if (!doc.contains("code") || !doc["code"].is_string()) {
        doc["code"] = "";
    }
    if (!doc.contains("inputs") || !doc["inputs"].is_array()) {
        doc["inputs"] = Ordered::array();
    }
    if (!doc.contains("outputs") || !doc["outputs"].is_array()) {
        doc["outputs"] = Ordered::array();
    }
    if (!doc.contains("secrets") || !doc["secrets"].is_array()) {
        doc["secrets"] = Ordered::array();
    }
    if (!doc.contains("timeoutSeconds") || !isFiniteJsonNumber(doc["timeoutSeconds"])) {
        doc["timeoutSeconds"] = 30;
    }
    if (!doc.contains("tests") || !doc["tests"].is_array()) {
        doc["tests"] = Ordered::array();
    }
}

bool validatePortObject(const Ordered& port, OpError& err) {
    if (!port.is_object() ||
        !port.contains("name") || !port["name"].is_string() || port["name"].get<std::string>().empty() ||
        !port.contains("type") || !port["type"].is_string() || port["type"].get<std::string>().empty()) {
        err = OpError{"invalid_argument", "Port must be an object with non-empty string 'name' and 'type'"};
        return false;
    }
    return true;
}

bool upsertNamedItem(
    Ordered& arr,
    const Ordered& item,
    const Ordered& op,
    OpError& err,
    bool& changedOut) {
    const std::string name = item["name"].get<std::string>();
    const Ordered before = arr;
    std::optional<std::size_t> existingIdx;
    for (std::size_t i = 0; i < arr.size(); ++i) {
        if (arr[i].is_object() && arr[i].value("name", std::string{}) == name) {
            existingIdx = i;
            break;
        }
    }
    if (existingIdx.has_value()) {
        if (op.contains("index")) {
            std::size_t idx = 0;
            if (!isNonNegativeIntJson(op["index"], idx) || idx >= arr.size()) {
                err = OpError{"invalid_argument", "Upsert index out of bounds"};
                return false;
            }
            arr.erase(arr.begin() + static_cast<std::ptrdiff_t>(*existingIdx));
            arr.insert(arr.begin() + static_cast<std::ptrdiff_t>(idx), item);
        } else {
            arr[*existingIdx] = item;
        }
    } else {
        std::size_t idx = arr.size();
        if (op.contains("index")) {
            if (!isNonNegativeIntJson(op["index"], idx) || idx > arr.size()) {
                err = OpError{"invalid_argument", "Upsert index out of bounds"};
                return false;
            }
        }
        arr.insert(arr.begin() + static_cast<std::ptrdiff_t>(idx), item);
    }
    changedOut = (arr != before);
    return true;
}

bool removeNamedItem(Ordered& arr, std::string_view name, OpError& err, std::string_view label) {
    for (std::size_t i = 0; i < arr.size(); ++i) {
        if (arr[i].is_object() && arr[i].value("name", std::string{}) == name) {
            arr.erase(arr.begin() + static_cast<std::ptrdiff_t>(i));
            return true;
        }
    }
    err = OpError{"not_found", std::string(label) + " not found: " + std::string(name)};
    return false;
}

void diffNamedArray(
    const Ordered& beforeArr,
    const Ordered& afterArr,
    Ordered& delta,
    std::string_view fieldName) {
    if (beforeArr == afterArr) {
        return;
    }
    std::unordered_map<std::string, const Ordered*> bMap;
    std::vector<std::string> bOrder;
    bOrder.reserve(beforeArr.size());
    for (const auto& item : beforeArr) {
        const std::string name = item.value("name", std::string{});
        bMap[name] = &item;
        bOrder.push_back(name);
    }
    std::unordered_set<std::string> aNames;
    std::vector<std::string> aOrder;
    aOrder.reserve(afterArr.size());
    Ordered removed = Ordered::array();
    Ordered upserted = Ordered::array();
    for (const auto& item : afterArr) {
        const std::string name = item.value("name", std::string{});
        aNames.insert(name);
        aOrder.push_back(name);
        auto it = bMap.find(name);
        if (it == bMap.end() || *(it->second) != item) {
            upserted.push_back(item);
        }
    }
    for (const auto& name : bOrder) {
        if (!aNames.contains(name)) {
            removed.push_back(name);
        }
    }
    Ordered section = Ordered::object();
    if (!removed.empty()) {
        section["removed"] = std::move(removed);
    }
    if (!upserted.empty()) {
        section["upserted"] = std::move(upserted);
    }
    if (bOrder != aOrder) {
        Ordered orderArr = Ordered::array();
        for (const auto& name : aOrder) {
            orderArr.push_back(name);
        }
        section["order"] = std::move(orderArr);
    }
    delta[std::string(fieldName)] = std::move(section);
}

bool applyNamedArrayDelta(Ordered& arr, const Ordered& section, OpError& err, std::string_view label) {
    if (section.contains("removed")) {
        if (!section["removed"].is_array()) {
            err = OpError{"invalid_delta", std::string(label) + " removed must be an array"};
            return false;
        }
        std::unordered_set<std::string> rm;
        for (const auto& n : section["removed"]) {
            if (!n.is_string()) {
                err = OpError{"invalid_delta", std::string(label) + " removed entries must be strings"};
                return false;
            }
            rm.insert(n.get<std::string>());
        }
        Ordered kept = Ordered::array();
        for (auto& item : arr) {
            if (!rm.contains(item.value("name", std::string{}))) {
                kept.push_back(std::move(item));
            }
        }
        arr = std::move(kept);
    }
    if (section.contains("upserted")) {
        if (!section["upserted"].is_array()) {
            err = OpError{"invalid_delta", std::string(label) + " upserted must be an array"};
            return false;
        }
        for (const auto& u : section["upserted"]) {
            if (!u.is_object() || !u.contains("name") || !u["name"].is_string() ||
                u["name"].get<std::string>().empty()) {
                err = OpError{"invalid_delta", std::string(label) + " upserted entries must be objects with non-empty string 'name'"};
                return false;
            }
            const std::string name = u["name"].get<std::string>();
            bool found = false;
            for (auto& existing : arr) {
                if (existing.value("name", std::string{}) == name) {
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
    if (section.contains("order")) {
        if (!reorderArrayDeterministically(
                arr,
                section["order"],
                [](const Ordered& item) { return item.is_object() ? item.value("name", std::string{}) : std::string{}; },
                err,
                label)) {
            return false;
        }
    }
    return true;
}

} // namespace

Ordered makeDefaultJsScriptDocument() {
    Ordered doc = Ordered::object();
    doc["schemaVersion"] = 1;
    doc["description"] = "";
    doc["code"] = "";
    doc["inputs"] = Ordered::array();
    doc["outputs"] = Ordered::array();
    doc["secrets"] = Ordered::array();
    doc["timeoutSeconds"] = 30;
    doc["tests"] = Ordered::array();
    return doc;
}

bool initJsScriptDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err) {
    if (!parsed.is_object()) {
        err = OpError{"invalid_document", "JsScript document must be a JSON object"};
        return false;
    }
    outWrapped = false;
    outDoc = parsed;
    ensureJsScriptStructure(outDoc);
    return true;
}

SingleOpResult executeJsScriptOp(
    Ordered& doc,
    bool /*wrapped*/,
    const Ordered& op,
    std::string_view /*idSeed*/,
    std::uint64_t /*batchOpIndex*/) {
    SingleOpResult res;
    if (!op.is_object() || !op.contains("op") || !op["op"].is_string()) {
        res.error = OpError{"invalid_op", "JsScript op must be an object with string 'op'"};
        return res;
    }
    ensureJsScriptStructure(doc);
    const std::string opName = op["op"].get<std::string>();

    if (opName == "setCode") {
        if (!op.contains("code") || !op["code"].is_string()) {
            res.error = OpError{"invalid_argument", "setCode requires string 'code'"};
            return res;
        }
        const std::string nextCode = op["code"].get<std::string>();
        const std::string prevCode = doc["code"].get<std::string>();
        doc["code"] = nextCode;
        res.ok = true;
        res.changed = (nextCode != prevCode);
        return res;
    }

    if (opName == "patchCodeRange") {
        if (!op.contains("startOffset") || !op.contains("endOffset") ||
            !op.contains("insertText") || !op["insertText"].is_string()) {
            res.error = OpError{"invalid_argument", "patchCodeRange requires startOffset, endOffset, and string insertText"};
            return res;
        }
        std::size_t startOff = 0;
        std::size_t endOff = 0;
        if (!isNonNegativeIntJson(op["startOffset"], startOff) ||
            !isNonNegativeIntJson(op["endOffset"], endOff) ||
            endOff < startOff) {
            res.error = OpError{"invalid_argument", "patchCodeRange requires non-negative integer offsets with endOffset >= startOffset"};
            return res;
        }
        const std::string curCode = doc["code"].get<std::string>();
        const auto patched = patch::applyUtf16RangeSplice(
            curCode, startOff, endOff, op["insertText"].get<std::string>());
        if (!patched.ok) {
            res.error = OpError{patched.errorCode, patched.errorMessage};
            return res;
        }
        doc["code"] = patched.text;
        res.ok = true;
        res.changed = patched.changed;
        return res;
    }

    if (opName == "setDescription") {
        if (!op.contains("description") || !op["description"].is_string()) {
            res.error = OpError{"invalid_argument", "setDescription requires string 'description'"};
            return res;
        }
        const std::string prev = doc["description"].get<std::string>();
        doc["description"] = op["description"];
        res.ok = true;
        res.changed = (doc["description"].get<std::string>() != prev);
        return res;
    }

    if (opName == "setTimeoutSeconds") {
        if (!op.contains("timeoutSeconds") || !isFiniteJsonNumber(op["timeoutSeconds"])) {
            res.error = OpError{"invalid_argument", "setTimeoutSeconds requires finite number 'timeoutSeconds'"};
            return res;
        }
        const double val = op["timeoutSeconds"].get<double>();
        if (val <= 0.0 || val > 1800.0) {
            res.error = OpError{"invalid_argument", "timeoutSeconds must be in (0, 1800]"};
            return res;
        }
        const Ordered prev = doc["timeoutSeconds"];
        doc["timeoutSeconds"] = op["timeoutSeconds"];
        res.ok = true;
        res.changed = (doc["timeoutSeconds"] != prev);
        return res;
    }

    if (opName == "setPalette") {
        if (!op.contains("palette")) {
            res.error = OpError{"invalid_argument", "setPalette requires 'palette' ({category} or null)"};
            return res;
        }
        const bool had = doc.contains("palette");
        const Ordered prev = had ? doc["palette"] : Ordered(nullptr);
        if (op["palette"].is_null()) {
            doc.erase("palette");
            res.ok = true;
            res.changed = had;
            return res;
        }
        if (!op["palette"].is_object() || !op["palette"].contains("category") ||
            !op["palette"]["category"].is_string()) {
            res.error = OpError{"invalid_argument", "palette must be {category: string} or null"};
            return res;
        }
        doc["palette"] = op["palette"];
        res.ok = true;
        res.changed = (!had || prev != doc["palette"]);
        return res;
    }

    if (opName == "setSecrets") {
        if (!op.contains("secrets") || !op["secrets"].is_array()) {
            res.error = OpError{"invalid_argument", "setSecrets requires string array 'secrets'"};
            return res;
        }
        for (const auto& item : op["secrets"]) {
            if (!item.is_string()) {
                res.error = OpError{"invalid_argument", "secrets entries must be strings"};
                return res;
            }
        }
        const Ordered prev = doc["secrets"];
        doc["secrets"] = op["secrets"];
        res.ok = true;
        res.changed = (doc["secrets"] != prev);
        return res;
    }

    if (opName == "upsertInputPort") {
        if (!op.contains("port") || !validatePortObject(op["port"], res.error)) {
            if (res.error.code.empty()) {
                res.error = OpError{"invalid_argument", "upsertInputPort requires valid 'port'"};
            }
            return res;
        }
        if (!upsertNamedItem(doc["inputs"], op["port"], op, res.error, res.changed)) {
            return res;
        }
        res.ok = true;
        return res;
    }

    if (opName == "removeInputPort") {
        if (!op.contains("name") || !op["name"].is_string() || op["name"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "removeInputPort requires non-empty string 'name'"};
            return res;
        }
        if (!removeNamedItem(doc["inputs"], op["name"].get<std::string>(), res.error, "Input port")) {
            return res;
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "upsertOutputPort") {
        if (!op.contains("port") || !validatePortObject(op["port"], res.error)) {
            if (res.error.code.empty()) {
                res.error = OpError{"invalid_argument", "upsertOutputPort requires valid 'port'"};
            }
            return res;
        }
        if (!upsertNamedItem(doc["outputs"], op["port"], op, res.error, res.changed)) {
            return res;
        }
        res.ok = true;
        return res;
    }

    if (opName == "removeOutputPort") {
        if (!op.contains("name") || !op["name"].is_string() || op["name"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "removeOutputPort requires non-empty string 'name'"};
            return res;
        }
        if (!removeNamedItem(doc["outputs"], op["name"].get<std::string>(), res.error, "Output port")) {
            return res;
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "upsertTestCase") {
        if (!op.contains("test") || !op["test"].is_object() ||
            !op["test"].contains("name") || !op["test"]["name"].is_string() ||
            op["test"]["name"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "upsertTestCase requires 'test' object with non-empty string 'name'"};
            return res;
        }
        Ordered testObj = op["test"];
        if (!testObj.contains("inputs")) {
            testObj["inputs"] = Ordered::object();
        }
        if (!upsertNamedItem(doc["tests"], testObj, op, res.error, res.changed)) {
            return res;
        }
        res.ok = true;
        return res;
    }

    if (opName == "removeTestCase") {
        if (!op.contains("name") || !op["name"].is_string() || op["name"].get<std::string>().empty()) {
            res.error = OpError{"invalid_argument", "removeTestCase requires non-empty string 'name'"};
            return res;
        }
        if (!removeNamedItem(doc["tests"], op["name"].get<std::string>(), res.error, "Test case")) {
            return res;
        }
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (opName == "setJsScriptMeta") {
        const Ordered before = doc;
        if (op.contains("name")) {
            if (!op["name"].is_string()) {
                res.error = OpError{"invalid_argument", "setJsScriptMeta name must be string"};
                return res;
            }
            doc["name"] = op["name"];
        }
        if (op.contains("description")) {
            if (!op["description"].is_string()) {
                res.error = OpError{"invalid_argument", "setJsScriptMeta description must be string"};
                return res;
            }
            doc["description"] = op["description"];
        }
        if (op.contains("timeoutSeconds")) {
            if (!isFiniteJsonNumber(op["timeoutSeconds"]) ||
                op["timeoutSeconds"].get<double>() <= 0.0 ||
                op["timeoutSeconds"].get<double>() > 1800.0) {
                res.error = OpError{"invalid_argument", "setJsScriptMeta timeoutSeconds must be in (0, 1800]"};
                return res;
            }
            doc["timeoutSeconds"] = op["timeoutSeconds"];
        }
        if (op.contains("secrets")) {
            if (!op["secrets"].is_array()) {
                res.error = OpError{"invalid_argument", "setJsScriptMeta secrets must be string array"};
                return res;
            }
            for (const auto& item : op["secrets"]) {
                if (!item.is_string()) {
                    res.error = OpError{"invalid_argument", "setJsScriptMeta secrets entries must be strings"};
                    return res;
                }
            }
            doc["secrets"] = op["secrets"];
        }
        if (op.contains("palette")) {
            if (op["palette"].is_null()) {
                doc.erase("palette");
            } else if (op["palette"].is_object() &&
                       op["palette"].contains("category") &&
                       op["palette"]["category"].is_string()) {
                doc["palette"] = op["palette"];
            } else {
                res.error = OpError{"invalid_argument", "setJsScriptMeta palette must be {category} or null"};
                return res;
            }
        }
        res.ok = true;
        res.changed = (doc != before);
        return res;
    }

    if (opName == "replaceJsScript") {
        if (!op.contains("document") || !op["document"].is_object()) {
            res.error = OpError{"invalid_argument", "replaceJsScript requires 'document' object"};
            return res;
        }
        Ordered nextDoc = op["document"];
        ensureJsScriptStructure(nextDoc);
        const bool changed = (nextDoc != doc);
        doc = std::move(nextDoc);
        res.ok = true;
        res.changed = changed;
        return res;
    }

    res.error = OpError{"unknown_op", "Unsupported jsscript op: " + opName};
    return res;
}

Ordered computeJsScriptDelta(const Ordered& before, const Ordered& after, bool /*wrapped*/) {
    Ordered delta = Ordered::object();
    delta["kind"] = "jsscript";

    const std::string bCode = before.value("code", std::string{});
    const std::string aCode = after.value("code", std::string{});
    if (bCode != aCode) {
        Ordered codeDelta = Ordered::object();
        codeDelta["replaced"] = true;
        codeDelta["unifiedDiff"] = patch::computeUnifiedDiff(bCode, aCode);
        codeDelta["byteLength"] = static_cast<std::uint64_t>(aCode.size());
        codeDelta["contentHash"] = sha256Hex(aCode);
        delta["code"] = std::move(codeDelta);
    }

    const Ordered emptyArr = Ordered::array();
    diffNamedArray(
        before.contains("inputs") ? before["inputs"] : emptyArr,
        after.contains("inputs") ? after["inputs"] : emptyArr,
        delta,
        "inputs");
    diffNamedArray(
        before.contains("outputs") ? before["outputs"] : emptyArr,
        after.contains("outputs") ? after["outputs"] : emptyArr,
        delta,
        "outputs");
    diffNamedArray(
        before.contains("tests") ? before["tests"] : emptyArr,
        after.contains("tests") ? after["tests"] : emptyArr,
        delta,
        "tests");

    Ordered metaSet = Ordered::object();
    Ordered metaUnset = Ordered::array();
    for (const auto& [k, v] : after.items()) {
        if (k == "code" || k == "inputs" || k == "outputs" || k == "tests") {
            continue;
        }
        if (!before.contains(k) || before[k] != v) {
            metaSet[k] = v;
        }
    }
    for (const auto& [k, v] : before.items()) {
        if (k == "code" || k == "inputs" || k == "outputs" || k == "tests") {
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

bool applyJsScriptDelta(Ordered& doc, bool /*wrapped*/, const Ordered& delta, OpError& err) {
    if (!delta.is_object() || delta.value("kind", std::string{}) != "jsscript") {
        err = OpError{"invalid_delta", "Expected jsscript delta with kind 'jsscript'"};
        return false;
    }
    ensureJsScriptStructure(doc);

    if (delta.contains("code")) {
        if (!delta["code"].is_object()) {
            err = OpError{"invalid_delta", "jsscript code delta must be an object"};
            return false;
        }
        const Ordered& cd = delta["code"];
        if (cd.contains("replaced") && !cd["replaced"].is_boolean()) {
            err = OpError{"invalid_delta", "jsscript code delta 'replaced' must be boolean"};
            return false;
        }
        const bool replaced = cd.value("replaced", false);
        const std::string curCode = doc["code"].get<std::string>();
        std::string nextCode = curCode;
        bool appliedPayload = false;

        if (cd.contains("unifiedDiff")) {
            if (!cd["unifiedDiff"].is_string()) {
                err = OpError{"invalid_delta", "jsscript code delta unifiedDiff must be a string"};
                return false;
            }
            const auto applied = patch::applyUnifiedDiff(curCode, cd["unifiedDiff"].get<std::string>());
            if (!applied.ok) {
                err = OpError{applied.errorCode, applied.errorMessage};
                return false;
            }
            nextCode = applied.text;
            appliedPayload = true;
        } else if (cd.contains("startOffset") || cd.contains("endOffset") || cd.contains("insertText")) {
            if (!cd.contains("startOffset") || !cd.contains("endOffset") ||
                !cd.contains("insertText") || !cd["insertText"].is_string()) {
                err = OpError{"invalid_delta", "Incomplete jsscript code range delta"};
                return false;
            }
            std::size_t s = 0;
            std::size_t e = 0;
            if (!isNonNegativeIntJson(cd["startOffset"], s) ||
                !isNonNegativeIntJson(cd["endOffset"], e) ||
                e < s) {
                err = OpError{"invalid_delta", "Invalid jsscript code delta offsets"};
                return false;
            }
            const auto applied = patch::applyUtf16RangeSplice(curCode, s, e, cd["insertText"].get<std::string>());
            if (!applied.ok) {
                err = OpError{applied.errorCode, applied.errorMessage};
                return false;
            }
            nextCode = applied.text;
            appliedPayload = true;
        } else if (cd.contains("code")) {
            if (!cd["code"].is_string()) {
                err = OpError{"invalid_delta", "jsscript code delta 'code' must be a string"};
                return false;
            }
            nextCode = cd["code"].get<std::string>();
            appliedPayload = true;
        }

        if (replaced && !appliedPayload) {
            err = OpError{"invalid_delta", "Replacement jsscript code delta requires unifiedDiff, splice range, or code"};
            return false;
        }

        if (cd.contains("byteLength")) {
            std::size_t expectedBytes = 0;
            if (!isNonNegativeIntJson(cd["byteLength"], expectedBytes) || expectedBytes != nextCode.size()) {
                err = OpError{"delta_mismatch", "Resulting jsscript code byteLength does not match delta byteLength"};
                return false;
            }
        }
        if (cd.contains("contentHash")) {
            if (!cd["contentHash"].is_string() || cd["contentHash"].get<std::string>() != sha256Hex(nextCode)) {
                err = OpError{"delta_mismatch", "Resulting jsscript code contentHash does not match delta contentHash"};
                return false;
            }
        }
        if (appliedPayload) {
            doc["code"] = std::move(nextCode);
        }
    }

    if (delta.contains("inputs")) {
        if (!delta["inputs"].is_object()) {
            err = OpError{"invalid_delta", "jsscript inputs delta must be an object"};
            return false;
        }
        if (!applyNamedArrayDelta(doc["inputs"], delta["inputs"], err, "inputs")) {
            return false;
        }
    }
    if (delta.contains("outputs")) {
        if (!delta["outputs"].is_object()) {
            err = OpError{"invalid_delta", "jsscript outputs delta must be an object"};
            return false;
        }
        if (!applyNamedArrayDelta(doc["outputs"], delta["outputs"], err, "outputs")) {
            return false;
        }
    }
    if (delta.contains("tests")) {
        if (!delta["tests"].is_object()) {
            err = OpError{"invalid_delta", "jsscript tests delta must be an object"};
            return false;
        }
        if (!applyNamedArrayDelta(doc["tests"], delta["tests"], err, "tests")) {
            return false;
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
