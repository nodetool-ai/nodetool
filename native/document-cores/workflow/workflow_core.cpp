#include "workflow_core.h"

#include "code_inference.h"
#include "common/id_seed.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace nodetool::document_cores::workflow {

namespace {

namespace savejson = nodetool::document_cores::savejson;
using Ordered = savejson::Ordered;

constexpr std::string_view kGroupType = "nodetool.workflows.base_node.Group";
constexpr std::string_view kLegacyGroupType = "nodetool.workflows.Group";
constexpr std::string_view kCommentType = "nodetool.workflows.base_node.Comment";
constexpr std::string_view kLegacyCommentType = "nodetool.workflows.Comment";
constexpr std::string_view kCodeType = "nodetool.code.Code";
constexpr std::string_view kRerouteType = "nodetool.control.Reroute";
constexpr std::string_view kLoopType = "nodetool.control.Loop";
constexpr std::string_view kSubgraphType = "nodetool.workflows.subgraph.Subgraph";
constexpr std::string_view kWorkflowNodeType = "nodetool.workflows.workflow_node.Workflow";
constexpr std::string_view kAppNodeType = "nodetool.workflows.app_node.App";

// Max accepted incoming revision so `revision_ + 1` can never overflow int64_t (ASTRA-DOC-CPP-12).
constexpr std::int64_t kMaxAcceptedRevision = std::numeric_limits<std::int64_t>::max() - 1;

constexpr const char* kWorkflowMetaFields[] = {
    "name", "description", "tags", "settings", "access"
};

bool isAllowedWorkflowMetaField(std::string_view key) noexcept {
    for (const char* f : kWorkflowMetaFields) {
        if (key == f) {
            return true;
        }
    }
    return false;
}

struct OpError {
    std::string code;
    std::string message;
};

std::optional<OpError> validateWorkflowMetaValue(
    std::string_view key,
    const Ordered& val,
    std::string_view errCode = "invalid_op") {
    if (key == "name") {
        if (val.is_null() || !val.is_string()) {
            return OpError{std::string(errCode), "Meta field 'name' must be a non-null string"};
        }
        return std::nullopt;
    }
    if (key == "description") {
        if (!val.is_null() && !val.is_string()) {
            return OpError{std::string(errCode), "Meta field 'description' must be a string or null"};
        }
        return std::nullopt;
    }
    if (key == "tags") {
        if (val.is_null()) {
            return std::nullopt;
        }
        if (!val.is_array()) {
            return OpError{std::string(errCode), "Meta field 'tags' must be an array of strings or null"};
        }
        for (const auto& item : val) {
            if (!item.is_string()) {
                return OpError{std::string(errCode), "Meta field 'tags' entries must be strings"};
            }
        }
        return std::nullopt;
    }
    if (key == "settings") {
        if (!val.is_null() && !val.is_object()) {
            return OpError{std::string(errCode), "Meta field 'settings' must be an object or null"};
        }
        return std::nullopt;
    }
    if (key == "access") {
        if (val.is_null() || !val.is_string()) {
            return OpError{std::string(errCode), "Meta field 'access' must be 'public' or 'private'"};
        }
        const std::string& s = val.get_ref<const std::string&>();
        if (s != "public" && s != "private") {
            return OpError{std::string(errCode), "Meta field 'access' must be 'public' or 'private'"};
        }
        return std::nullopt;
    }
    return OpError{std::string(errCode), "Disallowed metadata field: " + std::string(key)};
}

struct Point {
    double x = 0.0;
    double y = 0.0;
};

struct OpExecResult {
    bool ok = true;
    bool changed = false;
    OpError error;
    Ordered idMap = Ordered::object();
};

OpExecResult makeOpError(std::string code, std::string message) {
    OpExecResult res;
    res.ok = false;
    res.error = OpError{std::move(code), std::move(message)};
    return res;
}

WorkflowOpOutcome makeOutcomeError(
    std::string code,
    std::string message,
    std::int64_t revision,
    std::optional<std::size_t> failedIndex = std::nullopt) {
    WorkflowOpOutcome out;
    out.ok = false;
    out.changed = false;
    out.errorCode = std::move(code);
    out.errorMessage = std::move(message);
    out.failedIndex = failedIndex;
    out.revision = revision;
    out.document = Ordered::object();
    out.delta = Ordered::object();
    out.inverseDelta = Ordered::object();
    out.idMap = Ordered::object();
    return out;
}

std::string getStringOr(const Ordered& obj, std::string_view key, std::string_view fallback = {}) {
    if (!obj.is_object()) {
        return std::string(fallback);
    }
    const auto it = obj.find(std::string(key));
    if (it != obj.end() && it->is_string()) {
        return it->get<std::string>();
    }
    return std::string(fallback);
}

bool isFiniteNumber(const Ordered& val) {
    return val.is_number() && std::isfinite(val.get<double>());
}

bool isGroupNode(const Ordered& node) {
    const std::string type = getStringOr(node, "type");
    return type == kGroupType || type == kLegacyGroupType;
}

bool isCommentNode(const Ordered& node) {
    const std::string type = getStringOr(node, "type");
    return type == kCommentType || type == kLegacyCommentType;
}

bool isDynamicSchemaNodeType(std::string_view type) {
    return type == "fal.dynamic.FalDynamic" ||
           type == "fal.DynamicFal" ||
           type == "kie.dynamic_schema.KieAI" ||
           type == "kie.DynamicKie";
}

bool isSchemaManagedInputNode(const Ordered& node) {
    const std::string type = getStringOr(node, "type");
    if (type.starts_with("fal.") || type.starts_with("kie.") ||
        type.starts_with("replicate.") || type.starts_with("comfy.") ||
        type == kWorkflowNodeType || type == kSubgraphType) {
        return true;
    }
    const auto dataIt = node.find("data");
    if (dataIt != node.end() && dataIt->is_object()) {
        if (dataIt->contains("endpoint_id") || dataIt->contains("model_id")) {
            return true;
        }
    }
    return false;
}

bool isHexColor6(std::string_view s) {
    if (s.size() != 7U || s[0] != '#') {
        return false;
    }
    for (std::size_t i = 1; i < 7U; ++i) {
        const char c = s[i];
        const bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
        if (!ok) {
            return false;
        }
    }
    return true;
}

bool isLowerHexPrefix12(std::string_view s) noexcept {
    if (s.size() != 12U) {
        return false;
    }
    for (const char c : s) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
            return false;
        }
    }
    return true;
}

bool isLowerHex32(std::string_view s) noexcept {
    if (s.size() != 32U) {
        return false;
    }
    for (const char c : s) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
            return false;
        }
    }
    return true;
}

// Effective node property container helpers (ASTRA-DOC-CPP-96):
// when `data.properties` is an object, reads/writes/removals target it instead of flat `data`.
const Ordered* getEffectiveDataContainer(const Ordered& node) noexcept {
    const auto dataIt = node.find("data");
    if (dataIt == node.end() || !dataIt->is_object()) {
        return nullptr;
    }
    const auto propsIt = dataIt->find("properties");
    if (propsIt != dataIt->end() && propsIt->is_object()) {
        return &(*propsIt);
    }
    return &(*dataIt);
}

Ordered* getEffectiveDataContainerMutable(Ordered& node, bool createIfMissing) {
    if (!node.contains("data") || node["data"].is_null()) {
        if (!createIfMissing) {
            return nullptr;
        }
        node["data"] = Ordered::object();
    }
    if (!node["data"].is_object()) {
        return nullptr;
    }
    Ordered& data = node["data"];
    const auto propsIt = data.find("properties");
    if (propsIt != data.end() && propsIt->is_object()) {
        return &(*propsIt);
    }
    return &data;
}

bool isValidPortName(std::string_view name) {
    if (name.empty()) {
        return false;
    }
    const unsigned char first = static_cast<unsigned char>(name.front());
    if (first >= '0' && first <= '9') {
        return false;
    }
    if (name.front() == ' ' || name.front() == '\t' || name.back() == ' ' || name.back() == '\t') {
        return false;
    }
    if (name.starts_with("__") || name == "prototype" || name == "constructor") {
        return false;
    }
    for (const unsigned char c : name) {
        if (c < 0x20U || c == 0x7FU) {
            return false;
        }
    }
    return true;
}

// ── Type metadata parsing & compatibility ───────────────────────────────────

Ordered parseTypeString(std::string_view raw, int depth = 0) {
    Ordered out = Ordered::object();
    if (depth > 32) {
        return out;
    }
    while (!raw.empty() && (raw.front() == ' ' || raw.front() == '\t')) {
        raw.remove_prefix(1);
    }
    while (!raw.empty() && (raw.back() == ' ' || raw.back() == '\t')) {
        raw.remove_suffix(1);
    }
    if (raw.empty()) {
        return out;
    }
    const std::size_t open = raw.find('[');
    if (open == std::string_view::npos || raw.back() != ']') {
        out["type"] = std::string(raw);
        return out;
    }
    std::string_view base = raw.substr(0, open);
    while (!base.empty() && base.back() == ' ') {
        base.remove_suffix(1);
    }
    out["type"] = std::string(base);
    Ordered args = Ordered::array();
    std::string_view inner = raw.substr(open + 1, raw.size() - open - 2);
    int bracketDepth = 0;
    std::size_t start = 0;
    for (std::size_t i = 0; i <= inner.size(); ++i) {
        if (i < inner.size()) {
            if (inner[i] == '[') {
                ++bracketDepth;
            } else if (inner[i] == ']') {
                --bracketDepth;
            }
        }
        if (i == inner.size() || (inner[i] == ',' && bracketDepth == 0)) {
            Ordered arg = parseTypeString(inner.substr(start, i - start), depth + 1);
            if (arg.contains("type")) {
                args.push_back(std::move(arg));
            }
            start = i + 1;
        }
    }
    out["type_args"] = std::move(args);
    return out;
}

Ordered normalizeTypeMeta(const Ordered& value, int depth = 0) {
    if (depth > 64) {
        return Ordered::object();
    }
    if (value.is_string()) {
        return parseTypeString(value.get_ref<const std::string&>());
    }
    if (!value.is_object()) {
        return Ordered::object();
    }
    const auto typeIt = value.find("type");
    if (typeIt == value.end()) {
        return Ordered::object();
    }
    if (typeIt->is_string()) {
        const std::string& t = typeIt->get_ref<const std::string&>();
        if (t.empty()) {
            return Ordered::object();
        }
        if (t.find('[') != std::string::npos && !value.contains("type_args")) {
            return parseTypeString(t);
        }
        return value;
    }
    if (typeIt->is_object()) {
        return normalizeTypeMeta(*typeIt, depth + 1);
    }
    return Ordered::object();
}

bool validRawTypeJson(const Ordered& value, int depth = 0) {
    if (!value.is_object() || depth > 64) {
        return false;
    }
    const auto typeIt = value.find("type");
    if (typeIt == value.end() || !typeIt->is_string() || typeIt->get_ref<const std::string&>().empty()) {
        return false;
    }
    if (value.contains("optional") && !value["optional"].is_boolean()) {
        return false;
    }
    if (value.contains("type_name") && !value["type_name"].is_null() && !value["type_name"].is_string()) {
        return false;
    }
    if (value.contains("values") && !value["values"].is_null()) {
        if (!value["values"].is_array()) {
            return false;
        }
        for (const auto& item : value["values"]) {
            if (!item.is_string() && !item.is_number()) {
                return false;
            }
        }
    }
    if (value.contains("type_args")) {
        if (!value["type_args"].is_array()) {
            return false;
        }
        for (const auto& arg : value["type_args"]) {
            if (!validRawTypeJson(arg, depth + 1)) {
                return false;
            }
        }
    }
    return true;
}

std::string slotTypeKey(const Ordered& typeMeta) {
    const Ordered norm = normalizeTypeMeta(typeMeta);
    const std::string t = getStringOr(norm, "type");
    if (t == "list") {
        const auto argsIt = norm.find("type_args");
        if (argsIt != norm.end() && argsIt->is_array() && argsIt->size() == 1U) {
            const std::string elem = getStringOr((*argsIt)[0], "type");
            if (!elem.empty()) {
                return "list[" + elem + "]";
            }
        }
    }
    return t;
}

Ordered makeAnyTypeMeta() {
    Ordered t = Ordered::object();
    t["type"] = "any";
    t["type_args"] = Ordered::array();
    t["optional"] = false;
    return t;
}

// Mirrors ConnectionTypes.h `connectionTypesCompatible`.
bool connectionTypesCompatible(const Ordered& rawSource, const Ordered& rawTarget, int depth = 0) {
    if (depth > 64) {
        return false;
    }
    const Ordered source = normalizeTypeMeta(rawSource);
    const Ordered target = normalizeTypeMeta(rawTarget);
    const std::string a = getStringOr(source, "type");
    const std::string b = getStringOr(target, "type");
    if (a.empty() || b.empty()) {
        return false;
    }
    if (a == "any" || b == "any") {
        return true;
    }
    if ((a == "cv" && b == "chunk") || (a == "chunk" && b == "cv")) {
        return true;
    }
    const auto getArgs = [](const Ordered& obj) -> const Ordered* {
        const auto it = obj.find("type_args");
        if (it != obj.end() && it->is_array()) {
            return &(*it);
        }
        const auto alt = obj.find("args");
        if (alt != obj.end() && alt->is_array()) {
            return &(*alt);
        }
        return nullptr;
    };
    const Ordered* aArgs = getArgs(source);
    const Ordered* bArgs = getArgs(target);
    const std::size_t aaSize = aArgs != nullptr ? aArgs->size() : 0U;
    const std::size_t baSize = bArgs != nullptr ? bArgs->size() : 0U;

    if (a != "list" && b == "list" && baSize == 1U &&
        connectionTypesCompatible(source, (*bArgs)[0], depth + 1)) {
        return true;
    }
    if (a == "union") {
        if (aArgs != nullptr) {
            for (const auto& arg : *aArgs) {
                if (connectionTypesCompatible(arg, target, depth + 1)) {
                    return true;
                }
            }
        }
        return false;
    }
    if (b == "union") {
        if (bArgs != nullptr) {
            for (const auto& arg : *bArgs) {
                if (connectionTypesCompatible(source, arg, depth + 1)) {
                    return true;
                }
            }
        }
        return false;
    }
    if (b == "object") {
        return a != "str" && a != "number" && a != "boolean" && a != "null" &&
               a != "enum" && a != "list" && a != "dict" && a != "union" && a != "tuple";
    }
    if (b == "enum") {
        const std::string srcName = getStringOr(source, "type_name");
        const std::string tgtName = getStringOr(target, "type_name");
        return a == "str" || (a == "enum" && !srcName.empty() && srcName == tgtName);
    }
    if (a == "enum") {
        return b == "str";
    }
    if (a == "list") {
        return b == "list" &&
               (aaSize != 1U || baSize != 1U ||
                connectionTypesCompatible((*aArgs)[0], (*bArgs)[0], depth + 1));
    }
    if (a == "dict") {
        if (b != "dict") {
            return false;
        }
        if (aaSize < 2U || baSize < 2U) {
            return true;
        }
        return aaSize == 2U && baSize == 2U &&
               connectionTypesCompatible((*aArgs)[0], (*bArgs)[0], depth + 1) &&
               connectionTypesCompatible((*aArgs)[1], (*bArgs)[1], depth + 1);
    }
    return a == b;
}

Ordered seedValueForType(const Ordered& typeMeta) {
    const std::string kind = getStringOr(normalizeTypeMeta(typeMeta), "type");
    if (kind == "str" || kind == "text" || kind == "any") {
        return std::string{};
    }
    if (kind == "int" || kind == "float" || kind == "number") {
        return 0;
    }
    if (kind == "bool" || kind == "boolean") {
        return false;
    }
    if (kind == "list") {
        return Ordered::array();
    }
    if (kind == "dict") {
        return Ordered::object();
    }
    return nullptr;
}

bool valueMatchesType(const Ordered& typeMeta, const Ordered& value) {
    const Ordered norm = normalizeTypeMeta(typeMeta);
    const std::string kind = getStringOr(norm, "type");
    if (value.is_null()) {
        return kind == "any" || kind == "none" ||
               (norm.contains("optional") && norm["optional"].is_boolean() && norm["optional"].get<bool>());
    }
    if (kind.empty() || kind == "any") {
        return true;
    }
    if (kind == "str" || kind == "text" || kind == "string") {
        return value.is_string();
    }
    if (kind == "int" || kind == "integer") {
        if (!value.is_number()) {
            return false;
        }
        const double d = value.get<double>();
        return std::isfinite(d) && std::trunc(d) == d;
    }
    if (kind == "float" || kind == "number") {
        return isFiniteNumber(value);
    }
    if (kind == "bool" || kind == "boolean") {
        return value.is_boolean();
    }
    if (kind == "list") {
        return value.is_array();
    }
    if (kind == "dict" || kind == "object") {
        return value.is_object();
    }
    return true;
}

// ── Node geometry & graph helpers ───────────────────────────────────────────

Point positionOf(const Ordered& node) {
    const auto uiIt = node.find("ui_properties");
    if (uiIt == node.end() || !uiIt->is_object()) {
        return {};
    }
    const auto posIt = uiIt->find("position");
    if (posIt == uiIt->end() || !posIt->is_object()) {
        return {};
    }
    Point p;
    const auto xIt = posIt->find("x");
    const auto yIt = posIt->find("y");
    if (xIt != posIt->end() && isFiniteNumber(*xIt)) {
        p.x = xIt->get<double>();
    }
    if (yIt != posIt->end() && isFiniteNumber(*yIt)) {
        p.y = yIt->get<double>();
    }
    return p;
}

bool hasMalformedUiProperties(const Ordered& node) {
    const auto uiIt = node.find("ui_properties");
    return uiIt != node.end() && !uiIt->is_null() && !uiIt->is_object();
}

bool editableGeometry(const Ordered& node) {
    if (hasMalformedUiProperties(node)) {
        return false;
    }
    const auto uiIt = node.find("ui_properties");
    if (uiIt == node.end() || uiIt->is_null()) {
        return true;
    }
    const auto posIt = uiIt->find("position");
    return posIt == uiIt->end() || posIt->is_null() || posIt->is_object();
}

void setPosition(Ordered& node, Point pos) {
    if (!node.contains("ui_properties") || !node["ui_properties"].is_object()) {
        node["ui_properties"] = Ordered::object();
    }
    Ordered& ui = node["ui_properties"];
    if (!ui.contains("position") || !ui["position"].is_object()) {
        ui["position"] = Ordered::object();
    }
    ui["position"]["x"] = pos.x;
    ui["position"]["y"] = pos.y;
}

std::string parentIdOf(const Ordered& node) {
    return getStringOr(node, "parent_id");
}

std::unordered_map<std::string, Point> computeAbsolutePositions(
    const Ordered& nodes,
    const std::unordered_map<std::string, Point>& overrides = {}) {
    std::unordered_map<std::string, const Ordered*> byId;
    byId.reserve(nodes.size());
    for (const auto& n : nodes) {
        byId.emplace(getStringOr(n, "id"), &n);
    }
    std::unordered_map<std::string, Point> absolute;
    absolute.reserve(nodes.size());

    for (const auto& [id, _] : byId) {
        std::vector<std::string> path;
        std::unordered_set<std::string> visiting;
        std::string cur = id;
        while (!cur.empty() && byId.contains(cur) && !absolute.contains(cur) && !visiting.contains(cur)) {
            visiting.insert(cur);
            path.push_back(cur);
            cur = parentIdOf(*byId[cur]);
        }
        Point pos = absolute.contains(cur) ? absolute[cur] : Point{};
        for (auto it = path.rbegin(); it != path.rend(); ++it) {
            const auto ov = overrides.find(*it);
            if (ov != overrides.end()) {
                pos = ov->second;
            } else {
                const Point rel = positionOf(*byId[*it]);
                pos.x += rel.x;
                pos.y += rel.y;
            }
            absolute[*it] = pos;
        }
    }
    return absolute;
}

int findNodeIndex(const Ordered& nodes, std::string_view id) {
    for (std::size_t i = 0; i < nodes.size(); ++i) {
        if (getStringOr(nodes[i], "id") == id) {
            return static_cast<int>(i);
        }
    }
    return -1;
}

int findEdgeIndex(const Ordered& edges, std::string_view id) {
    for (std::size_t i = 0; i < edges.size(); ++i) {
        if (getStringOr(edges[i], "id") == id) {
            return static_cast<int>(i);
        }
    }
    return -1;
}

int findLinkIndex(const Ordered& links, std::string_view id) {
    for (std::size_t i = 0; i < links.size(); ++i) {
        if (getStringOr(links[i], "id") == id) {
            return static_cast<int>(i);
        }
    }
    return -1;
}

struct ResolveIdResult {
    int index = -1;
    std::string canonicalId;
    OpError error;
};

// Shared resource ID resolver (ASTRA-DOC-CPP-92):
// exact match first; unique 12-char lowercase hex prefix ONLY against 32-char lowercase hex IDs.
ResolveIdResult resolveEntityById(
    const Ordered& arr,
    std::string_view id,
    std::string_view kindLabel) {
    ResolveIdResult res;
    if (id.empty() || !arr.is_array()) {
        res.error = OpError{"not_found", "Unknown " + std::string(kindLabel) + " ID: " + std::string(id)};
        return res;
    }
    for (std::size_t i = 0; i < arr.size(); ++i) {
        const std::string itemId = getStringOr(arr[i], "id");
        if (itemId == id) {
            res.index = static_cast<int>(i);
            res.canonicalId = itemId;
            return res;
        }
    }
    if (isLowerHexPrefix12(id)) {
        int matchIdx = -1;
        std::string matchId;
        for (std::size_t i = 0; i < arr.size(); ++i) {
            const std::string itemId = getStringOr(arr[i], "id");
            if (isLowerHex32(itemId) && itemId.starts_with(id)) {
                if (matchIdx >= 0) {
                    res.error = OpError{"ambiguous_id", "Ambiguous " + std::string(kindLabel) + " ID prefix: " + std::string(id)};
                    return res;
                }
                matchIdx = static_cast<int>(i);
                matchId = itemId;
            }
        }
        if (matchIdx >= 0) {
            res.index = matchIdx;
            res.canonicalId = std::move(matchId);
            return res;
        }
    }
    res.error = OpError{"not_found", "Unknown " + std::string(kindLabel) + " ID: " + std::string(id)};
    return res;
}

bool isControlEdge(const Ordered& edge) {
    if (getStringOr(edge, "edge_type") == "control" ||
        getStringOr(edge, "sourceHandle") == "__control__" ||
        getStringOr(edge, "targetHandle") == "__control__" ||
        getStringOr(edge, "type") == "control") {
        return true;
    }
    const auto dataIt = edge.find("data");
    if (dataIt != edge.end() && dataIt->is_object() && getStringOr(*dataIt, "edge_type") == "control") {
        return true;
    }
    return false;
}

// ── NodeTypeContract helpers ────────────────────────────────────────────────

const Ordered* findContract(const Ordered& contracts, std::string_view nodeType) {
    if (!contracts.is_object()) {
        return nullptr;
    }
    const auto it = contracts.find(std::string(nodeType));
    if (it != contracts.end() && it->is_object()) {
        return &(*it);
    }
    return nullptr;
}

bool arrayContainsString(const Ordered& obj, std::string_view key, std::string_view needle) {
    const auto it = obj.find(std::string(key));
    if (it == obj.end() || !it->is_array()) {
        return false;
    }
    for (const auto& entry : *it) {
        if (entry.is_string() && entry.get_ref<const std::string&>() == needle) {
            return true;
        }
    }
    return false;
}

bool contractStaticInputTaken(const Ordered& contract, std::string_view name) {
    if (arrayContainsString(contract, "static_input_names", name)) {
        return true;
    }
    const auto propsIt = contract.find("properties");
    if (propsIt != contract.end() && propsIt->is_array()) {
        for (const auto& prop : *propsIt) {
            if (getStringOr(prop, "name") == name) {
                return true;
            }
        }
    }
    return false;
}

bool contractStaticOutputTaken(const Ordered& contract, std::string_view name) {
    if (arrayContainsString(contract, "static_output_names", name)) {
        return true;
    }
    const auto outsIt = contract.find("outputs");
    if (outsIt != contract.end() && outsIt->is_array()) {
        for (const auto& out : *outsIt) {
            if (getStringOr(out, "name") == name) {
                return true;
            }
        }
    }
    return false;
}

bool contractSupportsDynamicInputs(const Ordered& contract) {
    const auto it = contract.find("supports_dynamic_inputs");
    return it != contract.end() && it->is_boolean() && it->get<bool>();
}

bool contractSupportsDynamicOutputs(const Ordered& contract) {
    const auto it = contract.find("supports_dynamic_outputs");
    return it != contract.end() && it->is_boolean() && it->get<bool>();
}

bool contractAllowsDynamicSlotType(const Ordered& contract, const Ordered& candidateType) {
    const auto it = contract.find("allowed_dynamic_slot_types");
    if (it == contract.end() || !it->is_array() || it->empty()) {
        return true;
    }
    const std::string wantKey = slotTypeKey(candidateType);
    for (const auto& entry : *it) {
        if (slotTypeKey(entry) == wantKey) {
            return true;
        }
    }
    return false;
}

bool isLoopFeedbackPort(std::string_view nodeType, std::string_view handle, const Ordered& contracts) {
    if (nodeType == kLoopType && (handle == "next" || handle == "condition")) {
        return true;
    }
    const Ordered* contract = findContract(contracts, nodeType);
    if (contract != nullptr && arrayContainsString(*contract, "loop_feedback_ports", handle)) {
        return true;
    }
    return false;
}

std::string nodeCodeSource(const Ordered& node) {
    const Ordered* container = getEffectiveDataContainer(node);
    if (container == nullptr) {
        return {};
    }
    return getStringOr(*container, "code");
}

// ── Code node port inference (D4 §1) ────────────────────────────────────────

// Unions every currently connected outgoing handle of `node` into `node["dynamic_outputs"]`,
// preserving previous types from `previousOutputs` when present (ASTRA-DOC-CPP-97).
void preserveConnectedDynamicOutputs(
    Ordered& node,
    const Ordered& edges,
    const Ordered& previousOutputs) {
    if (!node.contains("dynamic_outputs") || !node["dynamic_outputs"].is_object()) {
        node["dynamic_outputs"] = Ordered::object();
    }
    Ordered& nextOutputs = node["dynamic_outputs"];
    const std::string nodeId = getStringOr(node, "id");
    if (!edges.is_array() || nodeId.empty()) {
        return;
    }
    for (const auto& edge : edges) {
        if (getStringOr(edge, "source") == nodeId) {
            const std::string handle = getStringOr(edge, "sourceHandle");
            if (!handle.empty() && handle != "__control__" && !nextOutputs.contains(handle)) {
                if (previousOutputs.is_object() && previousOutputs.contains(handle)) {
                    nextOutputs[handle] = previousOutputs[handle];
                } else {
                    nextOutputs[handle] = makeAnyTypeMeta();
                }
            }
        }
    }
}

void applyCodePortInference(Ordered& node, const Ordered& edges, bool replaceOutputs) {
    if (getStringOr(node, "type") != kCodeType) {
        return;
    }
    const std::string code = nodeCodeSource(node);
    const CodeAnalysisResult analysis = analyzeCodeBody(code);

    // Union inferred inputs into dynamic_properties (preserving manually added inputs).
    if (!node.contains("dynamic_properties") || !node["dynamic_properties"].is_object()) {
        node["dynamic_properties"] = Ordered::object();
    }
    Ordered& dynProps = node["dynamic_properties"];
    for (const auto& inputName : analysis.inferredInputs) {
        if (!dynProps.contains(inputName)) {
            dynProps[inputName] = std::string{};
        }
    }

    const Ordered existingOutputs =
        (node.contains("dynamic_outputs") && node["dynamic_outputs"].is_object())
            ? node["dynamic_outputs"]
            : Ordered::object();

    if (!replaceOutputs) {
        preserveConnectedDynamicOutputs(node, edges, existingOutputs);
        return;
    }

    // Replace dynamic_outputs with inferred outputs PLUS any currently connected outgoing handles.
    Ordered nextOutputs = Ordered::object();
    for (const auto& outName : analysis.inferredOutputs) {
        if (existingOutputs.contains(outName)) {
            nextOutputs[outName] = existingOutputs[outName];
        } else {
            nextOutputs[outName] = makeAnyTypeMeta();
        }
    }
    node["dynamic_outputs"] = std::move(nextOutputs);
    preserveConnectedDynamicOutputs(node, edges, existingOutputs);
}

// ── Subgraph / Child node port derivation & stale edge pruning ──────────────

std::string childGraphKey(const Ordered& node) {
    const std::string type = getStringOr(node, "type");
    if (type == kSubgraphType) {
        return "graph";
    }
    if (type == kWorkflowNodeType) {
        return "workflow_json";
    }
    if (type == kAppNodeType) {
        return "app_json";
    }
    return {};
}

bool isComfyNodeType(std::string_view type) {
    return type.starts_with("comfy.");
}

bool isComfyBoundaryNodeType(std::string_view type) {
    return type.starts_with("nodetool.input.") || type.starts_with("nodetool.output.");
}

bool isComfyNodeList(const Ordered& nodes) {
    if (!nodes.is_array()) {
        return false;
    }
    int comfy = 0;
    for (const auto& n : nodes) {
        const std::string type = getStringOr(n, "type");
        if (type == kCommentType || type == kGroupType ||
            type == "nodetool.workflows.base_node.Preview" || type == kRerouteType ||
            isComfyBoundaryNodeType(type)) {
            continue;
        }
        if (!isComfyNodeType(type)) {
            return false;
        }
        ++comfy;
    }
    return comfy > 0;
}

std::string comfyPromptField(const Ordered& node) {
    Ordered values = Ordered::object();
    if (node.contains("properties") && node["properties"].is_object()) {
        values = node["properties"];
    } else if (node.contains("data") && node["data"].is_object()) {
        values = node["data"];
    }
    if (getStringOr(node, "type").starts_with("comfy.PrimitiveString") &&
        values.contains("value") && values["value"].is_string()) {
        return "value";
    }
    for (const char* field : {"text", "prompt", "tags", "caption"}) {
        if (values.contains(field) && values[field].is_string()) {
            return field;
        }
    }
    return {};
}

std::string comfySaveKind(std::string_view classType) {
    if (!classType.starts_with("Save") && !classType.starts_with("VHS_VideoCombine")) {
        return {};
    }
    if (classType.find("Video") != std::string_view::npos) {
        return "video";
    }
    if (classType.find("Audio") != std::string_view::npos) {
        return "audio";
    }
    if (classType.find("Image") != std::string_view::npos ||
        classType.find("WEBP") != std::string_view::npos ||
        classType.find("PNG") != std::string_view::npos) {
        return "image";
    }
    return {};
}

Ordered exposeComfyInterface(const Ordered& graph) {
    if (!graph.is_object() || !graph.contains("nodes") || !graph["nodes"].is_array()) {
        return graph;
    }
    const Ordered& nodes = graph["nodes"];
    if (!isComfyNodeList(nodes)) {
        return graph;
    }
    for (const auto& n : nodes) {
        if (isComfyBoundaryNodeType(getStringOr(n, "type"))) {
            return graph;
        }
    }
    Ordered outGraph = graph;
    Ordered addedNodes = Ordered::array();
    Ordered addedEdges = Ordered::array();
    std::unordered_map<std::string, int> counts;
    const auto uniqueName = [&counts](const std::string& base) {
        const int c = ++counts[base];
        return c == 1 ? base : (base + "_" + std::to_string(c));
    };
    const auto makeBoundary = [](const std::string& id, const std::string& type, Ordered values,
                                 const Ordered& target, double dx) {
        const Point targetPos = positionOf(target);
        Ordered node = Ordered::object();
        node["id"] = id;
        node["type"] = type;
        node["data"] = values;
        node["properties"] = std::move(values);
        Ordered ui = Ordered::object();
        Ordered pos = Ordered::object();
        pos["x"] = targetPos.x + dx;
        pos["y"] = targetPos.y;
        ui["position"] = std::move(pos);
        ui["width"] = 280.0;
        node["ui_properties"] = std::move(ui);
        node["dynamic_properties"] = Ordered::object();
        node["dynamic_outputs"] = Ordered::object();
        return node;
    };
    const auto addInput = [&](const Ordered& target, const std::string& field, const std::string& type,
                              const std::string& name, Ordered value) {
        const std::string targetId = getStringOr(target, "id");
        const std::string id = "input_" + targetId + "_" + field;
        Ordered vals = Ordered::object();
        vals["name"] = name;
        vals["description"] = "";
        vals["value"] = std::move(value);
        addedNodes.push_back(makeBoundary(id, type, std::move(vals), target, -340.0));
        Ordered edge = Ordered::object();
        edge["id"] = id + "-" + targetId;
        edge["source"] = id;
        edge["sourceHandle"] = "output";
        edge["target"] = targetId;
        edge["targetHandle"] = field;
        addedEdges.push_back(std::move(edge));
    };

    // Find positive prompt node
    std::unordered_map<std::string, const Ordered*> byId;
    for (const auto& n : nodes) {
        byId.emplace(getStringOr(n, "id"), &n);
    }
    const Ordered* promptNode = nullptr;
    std::string promptField;
    if (graph.contains("edges") && graph["edges"].is_array()) {
        std::vector<std::string> queue;
        for (const auto& e : graph["edges"]) {
            if (getStringOr(e, "targetHandle") == "positive") {
                queue.push_back(getStringOr(e, "source"));
            }
        }
        std::unordered_set<std::string> seen;
        for (std::size_t qi = 0; qi < queue.size(); ++qi) {
            const std::string cur = queue[qi];
            if (!seen.insert(cur).second) {
                continue;
            }
            const auto found = byId.find(cur);
            if (found == byId.end()) {
                continue;
            }
            const std::string f = comfyPromptField(*found->second);
            if (!f.empty()) {
                promptNode = found->second;
                promptField = f;
                break;
            }
            for (const auto& e : graph["edges"]) {
                if (getStringOr(e, "target") == cur) {
                    queue.push_back(getStringOr(e, "source"));
                }
            }
        }
    }
    if (promptNode == nullptr) {
        const Ordered* only = nullptr;
        int encoders = 0;
        for (const auto& n : nodes) {
            const std::string type = getStringOr(n, "type");
            if (isComfyNodeType(type) && type.find("TextEncode") != std::string::npos && !comfyPromptField(n).empty()) {
                only = &n;
                ++encoders;
            }
        }
        if (encoders == 1 && only != nullptr) {
            promptNode = only;
            promptField = comfyPromptField(*only);
        }
    }
    if (promptNode != nullptr && !promptField.empty()) {
        Ordered val = "";
        if (promptNode->contains("properties") && (*promptNode)["properties"].is_object() &&
            (*promptNode)["properties"].contains(promptField)) {
            val = (*promptNode)["properties"][promptField];
        } else if (promptNode->contains("data") && (*promptNode)["data"].is_object() &&
                   (*promptNode)["data"].contains(promptField)) {
            val = (*promptNode)["data"][promptField];
        }
        addInput(*promptNode, promptField, "nodetool.input.StringInput", uniqueName("prompt"), std::move(val));
    }

    for (auto& n : outGraph["nodes"]) {
        const std::string type = getStringOr(n, "type");
        if (!isComfyNodeType(type)) {
            continue;
        }
        const std::string classType = type.substr(6); // strip "comfy."
        if (classType == "LoadImage" || classType == "LoadAudio" || classType == "LoadVideo") {
            const std::string kind = (classType == "LoadImage") ? "image"
                                     : (classType == "LoadAudio") ? "audio"
                                                                  : "video";
            const std::string inputType = (classType == "LoadImage") ? "nodetool.input.ImageInput"
                                          : (classType == "LoadAudio") ? "nodetool.input.AudioInput"
                                                                       : "nodetool.input.VideoInput";
            const std::string field = (classType == "LoadVideo") ? "file" : kind;
            Ordered mediaRef = Ordered::object();
            mediaRef["type"] = kind;
            mediaRef["uri"] = "";
            addInput(n, field, inputType, uniqueName(kind), std::move(mediaRef));
            continue;
        }
        const std::string kind = comfySaveKind(classType);
        if (kind.empty()) {
            continue;
        }
        const std::string origId = getStringOr(n, "id");
        const std::string id = "output_" + origId;
        Ordered vals = Ordered::object();
        vals["name"] = uniqueName("output");
        vals["description"] = "";
        addedNodes.push_back(makeBoundary(id, "nodetool.output.Output", std::move(vals), n, 340.0));
        Ordered edge = Ordered::object();
        edge["id"] = origId + "-" + id;
        edge["source"] = origId;
        edge["sourceHandle"] = "output";
        edge["target"] = id;
        edge["targetHandle"] = "value";
        addedEdges.push_back(std::move(edge));

        if (!n.contains("dynamic_outputs") || !n["dynamic_outputs"].is_object()) {
            n["dynamic_outputs"] = Ordered::object();
        }
        Ordered outType = Ordered::object();
        outType["type"] = kind;
        outType["optional"] = true;
        outType["type_args"] = Ordered::array();
        n["dynamic_outputs"]["output"] = std::move(outType);
    }

    for (auto& an : addedNodes) {
        outGraph["nodes"].push_back(std::move(an));
    }
    if (!outGraph.contains("edges") || !outGraph["edges"].is_array()) {
        outGraph["edges"] = Ordered::array();
    }
    for (auto& ae : addedEdges) {
        outGraph["edges"].push_back(std::move(ae));
    }
    return outGraph;
}

Ordered extractChildGraph(const Ordered& node) {
    const Ordered* data = getEffectiveDataContainer(node);
    const std::string key = childGraphKey(node);
    Ordered rawGraph = Ordered::object();
    if (data != nullptr) {
        if (key == "graph") {
            if (data->contains("graph") && (*data)["graph"].is_object()) {
                rawGraph = (*data)["graph"];
            }
        } else if (!key.empty()) {
            if (data->contains(key) && (*data)[key].is_object() &&
                (*data)[key].contains("graph") && (*data)[key]["graph"].is_object()) {
                rawGraph = (*data)[key]["graph"];
            }
        }
    }
    if (key == "workflow_json" && rawGraph.contains("nodes") && rawGraph["nodes"].is_object()) {
        Ordered arr = Ordered::array();
        for (const auto& [_, val] : rawGraph["nodes"].items()) {
            arr.push_back(val);
        }
        rawGraph["nodes"] = std::move(arr);
    }
    return rawGraph;
}

std::string mapChildIoSuffixType(std::string_view suffix, bool isInput) {
    const std::size_t trimLen = isInput ? 5U : 6U; // "Input" vs "Output"
    if (suffix.size() <= trimLen) {
        return {};
    }
    const std::string_view prefix = suffix.substr(0, suffix.size() - trimLen);
    if (prefix == "String" || prefix == "Text") return "str";
    if (prefix == "Integer") return "int";
    if (prefix == "Float") return "float";
    if (prefix == "Boolean") return "bool";
    if (prefix == "Image") return "image";
    if (prefix == "Audio") return "audio";
    if (prefix == "Video") return "video";
    return {};
}

Ordered withChildPorts(const Ordered& rawNode, const Ordered& contracts) {
    const std::string key = childGraphKey(rawNode);
    if (key.empty()) {
        return rawNode;
    }
    Ordered n = rawNode;
    const bool app = (key == "app_json");
    Ordered inputs = Ordered::object();
    Ordered outputs = Ordered::object();
    Ordered values = Ordered::object();

    const Ordered graph = exposeComfyInterface(extractChildGraph(n));
    const Ordered data = (n.contains("data") && n["data"].is_object()) ? n["data"] : Ordered::object();
    Ordered snapshot = (data.contains("app_json") && data["app_json"].is_object())
                           ? data["app_json"]
                           : Ordered::object();
    const Ordered bindings = (snapshot.contains("input_bindings") && snapshot["input_bindings"].is_object())
                                 ? snapshot["input_bindings"]
                                 : Ordered::object();
    Ordered constants = (bindings.empty() && snapshot.contains("constants") && snapshot["constants"].is_object())
                            ? snapshot["constants"]
                            : Ordered::object();
    const Ordered previous = (n.contains("dynamic_properties") && n["dynamic_properties"].is_object())
                                 ? n["dynamic_properties"]
                                 : Ordered::object();

    // Compute streaming nodes for app_json dynamic_output_correlation (ASTRA-DOC-CPP-98),
    // matching native/node-editor/src/document/ChildPorts.cpp.
    std::unordered_set<std::string> streaming;
    if (app && graph.contains("nodes") && graph["nodes"].is_array() &&
        graph.contains("edges") && graph["edges"].is_array()) {
        std::unordered_map<std::string, const Ordered*> byId;
        for (const auto& child : graph["nodes"]) {
            byId.emplace(getStringOr(child, "id"), &child);
        }
        std::unordered_map<std::string, std::vector<std::string>> downstream;
        std::vector<std::string> pending;
        for (const auto& edge : graph["edges"]) {
            if (isControlEdge(edge)) {
                continue;
            }
            const std::string srcId = getStringOr(edge, "source");
            const std::string srcHandle = getStringOr(edge, "sourceHandle");
            const std::string tgtId = getStringOr(edge, "target");
            std::string kind;
            const auto srcIt = byId.find(srcId);
            if (srcIt != byId.end()) {
                const Ordered& source = *srcIt->second;
                const Ordered* srcContract = findContract(contracts, getStringOr(source, "type"));
                if (srcContract != nullptr) {
                    const auto corrIt = srcContract->find("output_correlation");
                    if (corrIt != srcContract->end() && corrIt->is_object()) {
                        const auto handleIt = corrIt->find(srcHandle);
                        if (handleIt != corrIt->end() && handleIt->is_object()) {
                            kind = getStringOr(*handleIt, "kind");
                        }
                    }
                }
                if (kind.empty()) {
                    const auto dynCorrIt = source.find("dynamic_output_correlation");
                    if (dynCorrIt != source.end() && dynCorrIt->is_object()) {
                        const auto handleIt = dynCorrIt->find(srcHandle);
                        if (handleIt != dynCorrIt->end() && handleIt->is_object()) {
                            kind = getStringOr(*handleIt, "kind");
                        }
                    }
                }
            }
            if (kind == "iteration" || kind == "chunk") {
                if (streaming.insert(tgtId).second) {
                    pending.push_back(tgtId);
                }
            } else if (kind != "aggregate") {
                downstream[srcId].push_back(tgtId);
            }
        }
        for (std::size_t qi = 0; qi < pending.size(); ++qi) {
            const auto dIt = downstream.find(pending[qi]);
            if (dIt == downstream.end()) {
                continue;
            }
            for (const auto& tgt : dIt->second) {
                if (streaming.insert(tgt).second) {
                    pending.push_back(tgt);
                }
            }
        }
    }
    Ordered outputCorrelation = Ordered::object();

    if (graph.contains("nodes") && graph["nodes"].is_array()) {
        for (const auto& child : graph["nodes"]) {
            const std::string type = getStringOr(child, "type");
            const bool isInput = type.starts_with("nodetool.input.");
            const bool isOutput = type.starts_with("nodetool.output.");
            if (!isInput && !isOutput) {
                continue;
            }
            const Ordered d = (child.contains("data") && child["data"].is_object()) ? child["data"] : Ordered::object();
            const Ordered p = (d.contains("properties") && d["properties"].is_object()) ? d["properties"] : d;
            const std::size_t dotPos = type.rfind('.');
            const std::string suffix = (dotPos == std::string::npos) ? type : type.substr(dotPos + 1);
            std::string name = getStringOr(p, "name");
            if (name.empty()) {
                name = getStringOr(d, "title");
            }
            if (name.empty()) {
                name = suffix;
            }
            const std::string mapped = mapChildIoSuffixType(suffix, isInput);
            if (isInput && (name.empty() || (!app && mapped.empty() && !(p.contains("name") && p["name"].is_string())))) {
                continue;
            }
            if (isOutput && !app && mapped.empty() && suffix != "Output") {
                continue;
            }
            const std::string childId = getStringOr(child, "id");
            const Ordered binding = (bindings.contains(childId) && bindings[childId].is_object())
                                        ? bindings[childId]
                                        : Ordered::object();
            if (isInput && app && getStringOr(binding, "from") == "constant") {
                if (binding.contains("value")) {
                    constants[name] = binding["value"];
                } else {
                    constants[name] = nullptr;
                }
                continue;
            }
            if (isInput && app && constants.contains(name)) {
                continue;
            }

            Ordered port = Ordered::object();
            port["type"] = mapped.empty() ? "any" : mapped;
            port["optional"] = isInput;
            port["type_args"] = Ordered::array();
            if (isInput) {
                const Ordered* ioContract = findContract(contracts, type);
                if (ioContract != nullptr && ioContract->contains("outputs") &&
                    (*ioContract)["outputs"].is_array() && !(*ioContract)["outputs"].empty()) {
                    const Ordered& firstOut = (*ioContract)["outputs"][0];
                    if (firstOut.contains("type")) {
                        port = normalizeTypeMeta(firstOut["type"]);
                        port["optional"] = true;
                    }
                }
                Ordered slot = Ordered::object();
                slot["type"] = std::move(port);
                if (p.contains("description") && p["description"].is_string()) {
                    slot["description"] = p["description"];
                }
                inputs[name] = std::move(slot);

                Ordered seed = nullptr;
                bool hasSeed = false;
                if (p.contains("value") && !p["value"].is_null()) {
                    seed = p["value"];
                    hasSeed = true;
                }
                if (app && getStringOr(binding, "from") == "variable" &&
                    snapshot.contains("variables") && snapshot["variables"].is_array()) {
                    const std::string varId = getStringOr(binding, "variableId");
                    for (const auto& v : snapshot["variables"]) {
                        if (getStringOr(v, "id") == varId && v.contains("default") && !v["default"].is_null()) {
                            seed = v["default"];
                            hasSeed = true;
                            break;
                        }
                    }
                }
                if (previous.contains(name) && key != "workflow_json") {
                    values[name] = previous[name];
                } else if (hasSeed) {
                    values[name] = std::move(seed);
                } else {
                    values[name] = app ? Ordered(nullptr) : Ordered(std::string{});
                }
            } else {
                outputs[name] = std::move(port);
                if (app && streaming.contains(childId)) {
                    Ordered corr = Ordered::object();
                    corr["kind"] = "chunk";
                    corr["source"] = "__execution__";
                    outputCorrelation[name] = std::move(corr);
                }
            }
        }
    }

    if (app) {
        snapshot["constants"] = std::move(constants);
        Ordered nextData = data;
        nextData["app_json"] = std::move(snapshot);
        n["data"] = std::move(nextData);
        n["dynamic_output_correlation"] = std::move(outputCorrelation);
    }
    n["dynamic_inputs"] = std::move(inputs);
    n["dynamic_outputs"] = std::move(outputs);
    n["dynamic_properties"] = std::move(values);
    return n;
}

void removeStaleChildEdges(const Ordered& prevNode, const Ordered& nextNode, Ordered& edges) {
    if (childGraphKey(prevNode) == "app_json" || !edges.is_array()) {
        return;
    }
    const std::string nodeId = getStringOr(prevNode, "id");
    const auto hasInput = [](const Ordered& n, const std::string& name) {
        if (n.contains("dynamic_inputs") && n["dynamic_inputs"].is_object() && n["dynamic_inputs"].contains(name)) {
            return true;
        }
        if (n.contains("dynamic_properties") && n["dynamic_properties"].is_object() && n["dynamic_properties"].contains(name)) {
            return true;
        }
        return false;
    };
    const auto hasNextInput = [](const Ordered& n, const std::string& name) {
        return n.contains("dynamic_inputs") && n["dynamic_inputs"].is_object() && n["dynamic_inputs"].contains(name);
    };
    const auto hasOutput = [](const Ordered& n, const std::string& name) {
        return n.contains("dynamic_outputs") && n["dynamic_outputs"].is_object() && n["dynamic_outputs"].contains(name);
    };

    Ordered kept = Ordered::array();
    for (const auto& edge : edges) {
        if (getStringOr(edge, "target") == nodeId) {
            const std::string handle = getStringOr(edge, "targetHandle");
            if (hasInput(prevNode, handle) && !hasNextInput(nextNode, handle)) {
                continue;
            }
        }
        if (getStringOr(edge, "source") == nodeId) {
            const std::string handle = getStringOr(edge, "sourceHandle");
            if (hasOutput(prevNode, handle) && !hasOutput(nextNode, handle)) {
                continue;
            }
        }
        kept.push_back(edge);
    }
    edges = std::move(kept);
}

// ── Port resolution, collectsEdges, exposeConnectedInput, cycle detection ───

std::optional<Ordered> resolvePortType(
    const Ordered& rawNode,
    std::string_view handle,
    bool isOutput,
    const Ordered& contracts) {
    if (handle.empty()) {
        return std::nullopt;
    }
    const std::string type = getStringOr(rawNode, "type");
    const Ordered* contract = findContract(contracts, type);
    if (contract == nullptr) {
        return std::nullopt;
    }
    if (isOutput) {
        const auto outsIt = contract->find("outputs");
        if (outsIt != contract->end() && outsIt->is_array()) {
            for (const auto& slot : *outsIt) {
                if (getStringOr(slot, "name") == handle && slot.contains("type")) {
                    return normalizeTypeMeta(slot["type"]);
                }
            }
        }
        const auto dynOutIt = rawNode.find("dynamic_outputs");
        if (dynOutIt != rawNode.end() && dynOutIt->is_object()) {
            const auto found = dynOutIt->find(std::string(handle));
            if (found != dynOutIt->end()) {
                return normalizeTypeMeta(*found);
            }
        }
        if (type == kCodeType) {
            const auto inferred = inferredCodeOutputNames(nodeCodeSource(rawNode));
            if (std::find(inferred.begin(), inferred.end(), handle) != inferred.end()) {
                return makeAnyTypeMeta();
            }
        }
        return std::nullopt;
    }

    // Input port resolution
    const auto propsIt = contract->find("properties");
    if (propsIt != contract->end() && propsIt->is_array()) {
        for (const auto& prop : *propsIt) {
            if (getStringOr(prop, "name") == handle && prop.contains("type")) {
                return normalizeTypeMeta(prop["type"]);
            }
        }
    }
    const auto dynInIt = rawNode.find("dynamic_inputs");
    if (dynInIt != rawNode.end() && dynInIt->is_object()) {
        const auto found = dynInIt->find(std::string(handle));
        if (found != dynInIt->end()) {
            return normalizeTypeMeta(*found);
        }
    }
    const auto dynPropsIt = rawNode.find("dynamic_properties");
    if (dynPropsIt != rawNode.end() && dynPropsIt->is_object() && dynPropsIt->contains(std::string(handle))) {
        const bool inOutputs = rawNode.contains("dynamic_outputs") &&
                               rawNode["dynamic_outputs"].is_object() &&
                               rawNode["dynamic_outputs"].contains(std::string(handle));
        if (type == kCodeType || !inOutputs) {
            return makeAnyTypeMeta();
        }
    }
    if (type == kCodeType) {
        const auto inferred = inferredCodeInputNames(nodeCodeSource(rawNode));
        if (std::find(inferred.begin(), inferred.end(), handle) != inferred.end()) {
            return makeAnyTypeMeta();
        }
    }
    return std::nullopt;
}

bool isConcreteListType(const Ordered& typeMeta) {
    const Ordered norm = normalizeTypeMeta(typeMeta);
    if (getStringOr(norm, "type") != "list") {
        return false;
    }
    const auto argsIt = norm.find("type_args");
    if (argsIt == norm.end() || !argsIt->is_array() || argsIt->size() != 1U) {
        return false;
    }
    const std::string elemType = getStringOr((*argsIt)[0], "type");
    return !elemType.empty() && elemType != "any";
}

bool portCollectsEdges(
    const Ordered& targetNode,
    std::string_view targetHandle,
    bool control,
    const Ordered& contracts) {
    if (control) {
        return true;
    }
    const std::string type = getStringOr(targetNode, "type");
    const Ordered* contract = findContract(contracts, type);
    if (contract != nullptr) {
        const auto propsIt = contract->find("properties");
        if (propsIt != contract->end() && propsIt->is_array()) {
            for (const auto& prop : *propsIt) {
                if (getStringOr(prop, "name") == targetHandle) {
                    const auto ceIt = prop.find("collectsEdges");
                    if (ceIt != prop.end() && ceIt->is_boolean()) {
                        return ceIt->get<bool>();
                    }
                    if (prop.contains("type")) {
                        return isConcreteListType(prop["type"]);
                    }
                    return false;
                }
            }
        }
    }
    const auto dynInIt = targetNode.find("dynamic_inputs");
    if (dynInIt != targetNode.end() && dynInIt->is_object()) {
        const auto found = dynInIt->find(std::string(targetHandle));
        if (found != dynInIt->end()) {
            return isConcreteListType(*found);
        }
    }
    return false;
}

bool canDeclareDynamicInput(const Ordered& targetNode, const Ordered& targetContract, std::string_view handle) {
    const std::string type = getStringOr(targetNode, "type");
    if (!contractSupportsDynamicInputs(targetContract)) {
        return false;
    }
    if (!isValidPortName(handle) || type == kCodeType || isDynamicSchemaNodeType(type)) {
        return false;
    }
    if (contractStaticInputTaken(targetContract, handle)) {
        return false;
    }
    if (targetNode.contains("dynamic_outputs") && targetNode["dynamic_outputs"].is_object() &&
        targetNode["dynamic_outputs"].contains(std::string(handle))) {
        return false;
    }
    return true;
}

void declareDynamicInput(Ordered& targetNode, std::string_view handle, const Ordered& sourceType) {
    if (!targetNode.contains("dynamic_properties") || !targetNode["dynamic_properties"].is_object()) {
        targetNode["dynamic_properties"] = Ordered::object();
    }
    const Ordered normSrc = normalizeTypeMeta(sourceType);
    targetNode["dynamic_properties"][std::string(handle)] = seedValueForType(normSrc);
    if (getStringOr(normSrc, "type") != "any") {
        if (!targetNode.contains("dynamic_inputs") || !targetNode["dynamic_inputs"].is_object()) {
            targetNode["dynamic_inputs"] = Ordered::object();
        }
        Ordered slot = Ordered::object();
        slot["type"] = normSrc;
        targetNode["dynamic_inputs"][std::string(handle)] = std::move(slot);
    }
}

void exposeConnectedInput(Ordered& targetNode, std::string_view handle, const Ordered& targetContract) {
    if (handle.empty() || handle == "__control__") {
        return;
    }
    if (arrayContainsString(targetContract, "inline_fields", handle) ||
        arrayContainsString(targetContract, "input_fields", handle)) {
        return;
    }
    if (targetNode.contains("dynamic_properties") && targetNode["dynamic_properties"].is_object() &&
        targetNode["dynamic_properties"].contains(std::string(handle))) {
        return;
    }
    if (targetNode.contains("dynamic_inputs") && targetNode["dynamic_inputs"].is_object() &&
        targetNode["dynamic_inputs"].contains(std::string(handle))) {
        return;
    }
    bool declared = false;
    const auto propsIt = targetContract.find("properties");
    if (propsIt != targetContract.end() && propsIt->is_array()) {
        for (const auto& prop : *propsIt) {
            if (getStringOr(prop, "name") == handle) {
                declared = true;
                break;
            }
        }
    }
    if (!declared) {
        return;
    }
    if (!targetNode.contains("ui_properties") || !targetNode["ui_properties"].is_object()) {
        targetNode["ui_properties"] = Ordered::object();
    }
    Ordered& ui = targetNode["ui_properties"];
    if (!ui.contains("exposed_inputs") || !ui["exposed_inputs"].is_array()) {
        ui["exposed_inputs"] = Ordered::array();
    }
    for (const auto& existing : ui["exposed_inputs"]) {
        if (existing.is_string() && existing.get_ref<const std::string&>() == handle) {
            return;
        }
    }
    ui["exposed_inputs"].push_back(std::string(handle));
}

bool wouldCreateCycle(
    const Ordered& nodes,
    const Ordered& edges,
    std::string_view source,
    std::string_view target,
    std::string_view targetHandle,
    bool control,
    const Ordered& contracts) {
    if (source == target) {
        return true;
    }
    std::unordered_map<std::string, std::string> nodeTypes;
    nodeTypes.reserve(nodes.size());
    for (const auto& n : nodes) {
        nodeTypes.emplace(getStringOr(n, "id"), getStringOr(n, "type"));
    }
    const auto tgtTypeIt = nodeTypes.find(std::string(target));
    if (!control && tgtTypeIt != nodeTypes.end() &&
        isLoopFeedbackPort(tgtTypeIt->second, targetHandle, contracts)) {
        return false;
    }
    std::unordered_map<std::string, std::vector<std::string>> adj;
    for (const auto& e : edges) {
        const std::string eTgt = getStringOr(e, "target");
        const std::string eTgtHandle = getStringOr(e, "targetHandle");
        const auto etIt = nodeTypes.find(eTgt);
        if (!isControlEdge(e) && etIt != nodeTypes.end() &&
            isLoopFeedbackPort(etIt->second, eTgtHandle, contracts)) {
            continue;
        }
        adj[getStringOr(e, "source")].push_back(eTgt);
    }
    std::vector<std::string> stack;
    stack.emplace_back(target);
    std::unordered_set<std::string> visited;
    while (!stack.empty()) {
        std::string cur = std::move(stack.back());
        stack.pop_back();
        if (cur == source) {
            return true;
        }
        if (!visited.insert(cur).second) {
            continue;
        }
        const auto adjIt = adj.find(cur);
        if (adjIt != adj.end()) {
            for (const auto& next : adjIt->second) {
                stack.push_back(next);
            }
        }
    }
    return false;
}

// ── Graph structural validation ─────────────────────────────────────────────

std::optional<OpError> validateGraph(const Ordered& graph) {
    if (!graph.is_object()) {
        return OpError{"invalid_graph", "Workflow graph must be an object"};
    }
    if (!graph.contains("nodes") || !graph["nodes"].is_array() ||
        !graph.contains("edges") || !graph["edges"].is_array()) {
        return OpError{"invalid_graph", "Graph nodes and edges must be arrays"};
    }
    std::unordered_set<std::string> nodeIds;
    std::unordered_map<std::string, std::string> parents;
    for (const auto& node : graph["nodes"]) {
        if (!node.is_object()) {
            return OpError{"invalid_graph", "Graph node must be an object"};
        }
        const std::string id = getStringOr(node, "id");
        const auto typeIt = node.find("type");
        if (id.empty() || nodeIds.contains(id) || typeIt == node.end() || !typeIt->is_string() ||
            typeIt->get_ref<const std::string&>().empty()) {
            return OpError{"invalid_graph", "Invalid or duplicate node ID/type"};
        }
        if (node.contains("dynamic_outputs")) {
            if (!node["dynamic_outputs"].is_object()) {
                return OpError{"invalid_graph", "Dynamic outputs must be an object"};
            }
            for (const auto& [_, outType] : node["dynamic_outputs"].items()) {
                if (!validRawTypeJson(outType)) {
                    return OpError{"invalid_graph", "Invalid dynamic output type metadata"};
                }
            }
        }
        nodeIds.insert(id);
        parents[id] = parentIdOf(node);
    }
    for (const auto& [id, parent] : parents) {
        if (!parent.empty() && !nodeIds.contains(parent)) {
            return OpError{"invalid_graph", "Missing parent node: " + parent};
        }
    }
    std::unordered_set<std::string> complete;
    for (const auto& id : nodeIds) {
        std::unordered_set<std::string> path;
        std::string cur = id;
        while (!cur.empty() && !complete.contains(cur)) {
            if (!path.insert(cur).second) {
                return OpError{"invalid_graph", "Cyclic node parents"};
            }
            cur = parents[cur];
        }
        for (const auto& p : path) {
            complete.insert(p);
        }
    }

    std::unordered_set<std::string> edgeIds;
    for (const auto& edge : graph["edges"]) {
        if (!edge.is_object()) {
            return OpError{"invalid_graph", "Edge must be an object"};
        }
        const std::string src = getStringOr(edge, "source");
        const std::string tgt = getStringOr(edge, "target");
        if (!nodeIds.contains(src) || !nodeIds.contains(tgt)) {
            return OpError{"invalid_graph", "Invalid edge endpoint"};
        }
        const auto shIt = edge.find("sourceHandle");
        const auto thIt = edge.find("targetHandle");
        if (shIt == edge.end() || !shIt->is_string() || thIt == edge.end() || !thIt->is_string()) {
            return OpError{"invalid_graph", "Edge requires named ports"};
        }
        const std::string eid = getStringOr(edge, "id");
        if (!eid.empty() && !edgeIds.insert(eid).second) {
            return OpError{"invalid_graph", "Duplicate edge ID: " + eid};
        }
    }

    if (graph.contains("links") && !graph["links"].is_null()) {
        if (!graph["links"].is_array()) {
            return OpError{"invalid_graph", "Graph links must be an array"};
        }
        std::unordered_set<std::string> linkIds;
        for (const auto& link : graph["links"]) {
            if (!link.is_object()) {
                return OpError{"invalid_graph", "Link must be an object"};
            }
            const std::string lid = getStringOr(link, "id");
            const std::string src = getStringOr(link, "source");
            const std::string tgt = getStringOr(link, "target");
            if (lid.empty() || !linkIds.insert(lid).second) {
                return OpError{"invalid_graph", "Link requires a unique non-empty ID"};
            }
            if (!nodeIds.contains(src) || !nodeIds.contains(tgt)) {
                return OpError{"invalid_graph", "Invalid link endpoint"};
            }
            for (const char* f : {"label", "kind"}) {
                const auto fit = link.find(f);
                if (fit != link.end() && !fit->is_null() && !fit->is_string()) {
                    return OpError{"invalid_graph", "Link label and kind must be strings or null"};
                }
            }
        }
    }
    return std::nullopt;
}

// ── Incremental Delta computation ───────────────────────────────────────────

bool hasStableUniqueIds(const Ordered& arr) {
    if (!arr.is_array()) {
        return true;
    }
    std::unordered_set<std::string> seen;
    seen.reserve(arr.size());
    for (const auto& item : arr) {
        if (!item.is_object()) {
            return false;
        }
        const auto idIt = item.find("id");
        if (idIt == item.end() || !idIt->is_string() || idIt->get_ref<const std::string&>().empty()) {
            return false;
        }
        if (!seen.insert(idIt->get_ref<const std::string&>()).second) {
            return false;
        }
    }
    return true;
}

bool diffEntityArrays(
    const Ordered& beforeArr,
    const Ordered& afterArr,
    Ordered& fwdOut,
    Ordered& invOut) {
    fwdOut = Ordered::object();
    invOut = Ordered::object();

    // If either side lacks stable unique IDs (e.g. ID-less edges), emit an ordered
    // replacement delta so rows never collide under "" (ASTRA-DOC-CPP-14).
    if (!hasStableUniqueIds(beforeArr) || !hasStableUniqueIds(afterArr)) {
        const Ordered normBefore = beforeArr.is_array() ? beforeArr : Ordered::array();
        const Ordered normAfter = afterArr.is_array() ? afterArr : Ordered::array();
        const bool changed = (savejson::stringifyExact(normBefore, 0) != savejson::stringifyExact(normAfter, 0));
        fwdOut["removed"] = Ordered::array();
        fwdOut["upserted"] = Ordered::array();
        fwdOut["replace"] = normAfter;
        invOut["removed"] = Ordered::array();
        invOut["upserted"] = Ordered::array();
        invOut["replace"] = normBefore;
        return changed;
    }

    std::unordered_map<std::string, const Ordered*> beforeById;
    std::unordered_map<std::string, std::string> beforeSerialized;
    std::vector<std::string> beforeOrder;
    if (beforeArr.is_array()) {
        beforeOrder.reserve(beforeArr.size());
        for (const auto& item : beforeArr) {
            const std::string id = getStringOr(item, "id");
            beforeById[id] = &item;
            beforeSerialized[id] = savejson::stringifyExact(item, 0);
            beforeOrder.push_back(id);
        }
    }

    std::unordered_set<std::string> afterIds;
    std::vector<std::string> afterOrder;
    Ordered fwdRemoved = Ordered::array();
    Ordered fwdUpserted = Ordered::array();
    Ordered invRemoved = Ordered::array();
    Ordered invUpserted = Ordered::array();

    if (afterArr.is_array()) {
        afterOrder.reserve(afterArr.size());
        for (const auto& item : afterArr) {
            const std::string id = getStringOr(item, "id");
            afterIds.insert(id);
            afterOrder.push_back(id);
            const auto found = beforeById.find(id);
            if (found == beforeById.end()) {
                fwdUpserted.push_back(item);
                invRemoved.push_back(id);
            } else if (beforeSerialized[id] != savejson::stringifyExact(item, 0)) {
                fwdUpserted.push_back(item);
                invUpserted.push_back(*found->second);
            }
        }
    }
    if (beforeArr.is_array()) {
        for (const auto& item : beforeArr) {
            const std::string id = getStringOr(item, "id");
            if (!afterIds.contains(id)) {
                fwdRemoved.push_back(id);
                invUpserted.push_back(item);
            }
        }
    }

    const bool orderChanged = (beforeOrder != afterOrder);
    const bool changed = !fwdRemoved.empty() || !fwdUpserted.empty() || orderChanged;
    fwdOut["removed"] = std::move(fwdRemoved);
    fwdOut["upserted"] = std::move(fwdUpserted);
    invOut["removed"] = std::move(invRemoved);
    invOut["upserted"] = std::move(invUpserted);
    // Encode row order whenever the array changed so forward and inverse replay preserve exact order (ASTRA-DOC-CPP-15).
    if (changed) {
        Ordered fwdOrderJson = Ordered::array();
        for (const auto& id : afterOrder) {
            fwdOrderJson.push_back(id);
        }
        Ordered invOrderJson = Ordered::array();
        for (const auto& id : beforeOrder) {
            invOrderJson.push_back(id);
        }
        fwdOut["order"] = std::move(fwdOrderJson);
        invOut["order"] = std::move(invOrderJson);
    }
    return changed;
}

bool computeWorkflowDelta(
    const Ordered& beforeDoc,
    const Ordered& afterDoc,
    Ordered& forwardDelta,
    Ordered& inverseDelta) {
    const Ordered emptyArr = Ordered::array();
    const auto getGraphArr = [&emptyArr](const Ordered& doc, std::string_view key) -> const Ordered& {
        const auto gIt = doc.find("graph");
        if (gIt != doc.end() && gIt->is_object()) {
            const auto aIt = gIt->find(std::string(key));
            if (aIt != gIt->end() && aIt->is_array()) {
                return *aIt;
            }
        }
        return emptyArr;
    };
    const auto hasGraphField = [](const Ordered& doc, std::string_view key) -> bool {
        const auto gIt = doc.find("graph");
        if (gIt == doc.end() || !gIt->is_object()) {
            return false;
        }
        const auto aIt = gIt->find(std::string(key));
        return aIt != gIt->end() && aIt->is_array();
    };

    Ordered fwdNodes;
    Ordered invNodes;
    Ordered fwdEdges;
    Ordered invEdges;
    Ordered fwdLinks;
    Ordered invLinks;

    const bool nodesChanged = diffEntityArrays(
        getGraphArr(beforeDoc, "nodes"), getGraphArr(afterDoc, "nodes"), fwdNodes, invNodes);
    const bool edgesChanged = diffEntityArrays(
        getGraphArr(beforeDoc, "edges"), getGraphArr(afterDoc, "edges"), fwdEdges, invEdges);
    bool linksChanged = diffEntityArrays(
        getGraphArr(beforeDoc, "links"), getGraphArr(afterDoc, "links"), fwdLinks, invLinks);

    // Encode optional `links` array presence so undo removes `links` when originally omitted (ASTRA-DOC-CPP-15).
    const bool hadBeforeLinks = hasGraphField(beforeDoc, "links");
    const bool hasAfterLinks = hasGraphField(afterDoc, "links");
    if (hadBeforeLinks != hasAfterLinks) {
        linksChanged = true;
    }
    fwdLinks["present"] = hasAfterLinks;
    invLinks["present"] = hadBeforeLinks;

    Ordered fwdMetaSet = Ordered::object();
    Ordered fwdMetaUnset = Ordered::array();
    Ordered invMetaSet = Ordered::object();
    Ordered invMetaUnset = Ordered::array();
    bool metaChanged = false;

    for (const char* key : kWorkflowMetaFields) {
        const bool hadBefore = beforeDoc.contains(key);
        const bool hasAfter = afterDoc.contains(key);
        if (!hadBefore && hasAfter) {
            fwdMetaSet[key] = afterDoc[key];
            invMetaUnset.push_back(key);
            metaChanged = true;
        } else if (hadBefore && !hasAfter) {
            fwdMetaUnset.push_back(key);
            invMetaSet[key] = beforeDoc[key];
            metaChanged = true;
        } else if (hadBefore && hasAfter &&
                   savejson::stringifyExact(beforeDoc[key], 0) != savejson::stringifyExact(afterDoc[key], 0)) {
            fwdMetaSet[key] = afterDoc[key];
            invMetaSet[key] = beforeDoc[key];
            metaChanged = true;
        }
    }

    forwardDelta = Ordered::object();
    forwardDelta["kind"] = "workflow";
    forwardDelta["nodes"] = std::move(fwdNodes);
    forwardDelta["edges"] = std::move(fwdEdges);
    forwardDelta["links"] = std::move(fwdLinks);
    Ordered fwdMeta = Ordered::object();
    fwdMeta["set"] = std::move(fwdMetaSet);
    fwdMeta["unset"] = std::move(fwdMetaUnset);
    forwardDelta["meta"] = std::move(fwdMeta);

    inverseDelta = Ordered::object();
    inverseDelta["kind"] = "workflow";
    inverseDelta["nodes"] = std::move(invNodes);
    inverseDelta["edges"] = std::move(invEdges);
    inverseDelta["links"] = std::move(invLinks);
    Ordered invMeta = Ordered::object();
    invMeta["set"] = std::move(invMetaSet);
    invMeta["unset"] = std::move(invMetaUnset);
    inverseDelta["meta"] = std::move(invMeta);

    return nodesChanged || edgesChanged || linksChanged || metaChanged;
}

// ── Single canonical workflow op reducer ────────────────────────────────────

OpExecResult applySingleOp(
    Ordered& doc,
    const Ordered& opObj,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    const Ordered& contracts) {
    if (!opObj.is_object() || !opObj.contains("op") || !opObj["op"].is_string()) {
        return makeOpError("invalid_op", "Workflow operation must be an object with string field 'op'");
    }
    const std::string& op = opObj["op"].get_ref<const std::string&>();
    std::uint64_t mintOrdinal = 0;

    const auto mintIdOrError = [&](std::string& outId) -> std::optional<OpError> {
        if (idSeed.empty()) {
            return OpError{"invalid_id_seed", "Deterministic ID minting requires a non-empty idSeed"};
        }
        outId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal);
        ++mintOrdinal;
        return std::nullopt;
    };

    // ── Metadata op ─────────────────────────────────────────────────────────
    if (op == "setWorkflowMeta") {
        bool anyChange = false;
        for (const auto& [k, v] : opObj.items()) {
            if (k == "op") {
                continue;
            }
            if (!isAllowedWorkflowMetaField(k)) {
                return makeOpError("invalid_op", "Disallowed metadata field: " + k);
            }
            if (auto err = validateWorkflowMetaValue(k, v, "invalid_op")) {
                return makeOpError(err->code, err->message);
            }
            if (!doc.contains(k) || savejson::stringifyExact(doc[k], 0) != savejson::stringifyExact(v, 0)) {
                doc[k] = v;
                anyChange = true;
            }
        }
        OpExecResult res;
        res.ok = true;
        res.changed = anyChange;
        return res;
    }

    // ── Escape hatch: replaceGraph ──────────────────────────────────────────
    if (op == "replaceGraph") {
        if (!opObj.contains("graph") || !opObj["graph"].is_object()) {
            return makeOpError("invalid_op", "replaceGraph requires object field 'graph'");
        }
        if (auto err = validateGraph(opObj["graph"])) {
            return makeOpError(err->code, err->message);
        }
        doc["graph"] = opObj["graph"];
        OpExecResult res;
        res.ok = true;
        res.changed = true;
        return res;
    }

    if (!doc.contains("graph") || !doc["graph"].is_object()) {
        doc["graph"] = Ordered::object();
    }
    Ordered& graph = doc["graph"];
    if (!graph.contains("nodes") || !graph["nodes"].is_array()) {
        graph["nodes"] = Ordered::array();
    }
    if (!graph.contains("edges") || !graph["edges"].is_array()) {
        graph["edges"] = Ordered::array();
    }
    Ordered& nodes = graph["nodes"];
    Ordered& edges = graph["edges"];
    const bool hadLinksField = graph.contains("links") && graph["links"].is_array();
    Ordered links = hadLinksField ? graph["links"] : Ordered::array();
    bool keepLinks = hadLinksField;

    OpExecResult result;
    result.ok = true;
    result.changed = true;

    // ── addNode ─────────────────────────────────────────────────────────────
    if (op == "addNode") {
        if (!opObj.contains("node") || !opObj["node"].is_object()) {
            return makeOpError("invalid_op", "addNode requires object field 'node'");
        }
        Ordered node = opObj["node"];
        const std::string nodeType = getStringOr(node, "type");
        if (nodeType.empty()) {
            return makeOpError("invalid_op", "Node requires non-empty string 'type'");
        }
        const Ordered* contract = findContract(contracts, nodeType);
        if (contract == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for node type: " + nodeType);
        }
        std::string nodeId = getStringOr(node, "id");
        if (nodeId.empty()) {
            if (auto err = mintIdOrError(nodeId)) {
                return makeOpError(err->code, err->message);
            }
            node["id"] = nodeId;
            result.idMap["node"] = nodeId;
        }
        if (findNodeIndex(nodes, nodeId) >= 0) {
            return makeOpError("duplicate_id", "Node ID already exists: " + nodeId);
        }
        const std::string parentId = parentIdOf(node);
        if (!parentId.empty()) {
            const ResolveIdResult parentRes = resolveEntityById(nodes, parentId, "node");
            if (parentRes.index < 0) {
                return makeOpError(parentRes.error.code, parentRes.error.message);
            }
            node["parent_id"] = parentRes.canonicalId;
        }

        // Seed default properties from NodeTypeContract.properties
        const auto propsIt = contract->find("properties");
        if (propsIt != contract->end() && propsIt->is_array()) {
            if (!node.contains("data") || node["data"].is_null()) {
                node["data"] = Ordered::object();
            }
            if (node["data"].is_object()) {
                Ordered& data = node["data"];
                for (const auto& prop : *propsIt) {
                    const std::string pname = getStringOr(prop, "name");
                    if (pname.empty()) {
                        continue;
                    }
                    if (!data.contains(pname) && prop.contains("default")) {
                        data[pname] = prop["default"];
                    }
                }
            }
        }

        // Run code_inference on nodetool.code.Code
        if (nodeType == kCodeType) {
            const bool hasCode = !nodeCodeSource(node).empty();
            applyCodePortInference(node, edges, hasCode);
        }

        nodes.push_back(std::move(node));
    }

    // ── removeNodes ─────────────────────────────────────────────────────────
    else if (op == "removeNodes") {
        if (!opObj.contains("ids") || !opObj["ids"].is_array() || opObj["ids"].empty()) {
            return makeOpError("invalid_op", "removeNodes requires non-empty array 'ids'");
        }
        bool cascadeChildren = true;
        if (opObj.contains("cascadeChildren")) {
            if (!opObj["cascadeChildren"].is_boolean()) {
                return makeOpError("invalid_op", "cascadeChildren must be a boolean");
            }
            cascadeChildren = opObj["cascadeChildren"].get<bool>();
        }
        std::unordered_set<std::string> selected;
        for (const auto& idVal : opObj["ids"]) {
            if (!idVal.is_string()) {
                return makeOpError("not_found", "Unknown node ID in removeNodes");
            }
            const ResolveIdResult r = resolveEntityById(nodes, idVal.get_ref<const std::string&>(), "node");
            if (r.index < 0) {
                return makeOpError(r.error.code, r.error.message);
            }
            selected.insert(r.canonicalId);
        }

        if (cascadeChildren) {
            std::unordered_map<std::string, std::vector<std::string>> children;
            for (const auto& n : nodes) {
                const std::string p = parentIdOf(n);
                if (!p.empty()) {
                    children[p].push_back(getStringOr(n, "id"));
                }
            }
            std::vector<std::string> stack(selected.begin(), selected.end());
            while (!stack.empty()) {
                std::string cur = std::move(stack.back());
                stack.pop_back();
                const auto it = children.find(cur);
                if (it != children.end()) {
                    for (const auto& ch : it->second) {
                        if (selected.insert(ch).second) {
                            stack.push_back(ch);
                        }
                    }
                }
            }
            Ordered keptNodes = Ordered::array();
            for (const auto& n : nodes) {
                if (!selected.contains(getStringOr(n, "id"))) {
                    keptNodes.push_back(n);
                }
            }
            nodes = std::move(keptNodes);
        } else {
            // Promote children of removed nodes, preserving absolute positions.
            const auto absPos = computeAbsolutePositions(nodes);
            std::unordered_map<std::string, std::string> parentById;
            for (const auto& n : nodes) {
                parentById[getStringOr(n, "id")] = parentIdOf(n);
            }
            Ordered keptNodes = Ordered::array();
            for (const auto& n : nodes) {
                const std::string nid = getStringOr(n, "id");
                if (selected.contains(nid)) {
                    continue;
                }
                const std::string oldParent = parentIdOf(n);
                if (!oldParent.empty() && selected.contains(oldParent)) {
                    if (!editableGeometry(n)) {
                        return makeOpError("invalid_op", "Unsupported node geometry");
                    }
                    Ordered promoted = n;
                    std::string newParent = oldParent;
                    while (!newParent.empty() && selected.contains(newParent)) {
                        newParent = parentById[newParent];
                    }
                    if (newParent.empty()) {
                        promoted.erase("parent_id");
                    } else {
                        promoted["parent_id"] = newParent;
                    }
                    const Point childAbs = absPos.at(nid);
                    const Point parentAbs = newParent.empty() ? Point{} : absPos.at(newParent);
                    const double relX = childAbs.x - parentAbs.x;
                    const double relY = childAbs.y - parentAbs.y;
                    if (!std::isfinite(relX) || !std::isfinite(relY)) {
                        return makeOpError("invalid_op", "Computed relative node position is not finite");
                    }
                    setPosition(promoted, Point{relX, relY});
                    keptNodes.push_back(std::move(promoted));
                } else {
                    keptNodes.push_back(n);
                }
            }
            nodes = std::move(keptNodes);
        }

        Ordered keptEdges = Ordered::array();
        for (const auto& e : edges) {
            if (!selected.contains(getStringOr(e, "source")) && !selected.contains(getStringOr(e, "target"))) {
                keptEdges.push_back(e);
            }
        }
        edges = std::move(keptEdges);

        Ordered keptLinks = Ordered::array();
        for (const auto& l : links) {
            if (!selected.contains(getStringOr(l, "source")) && !selected.contains(getStringOr(l, "target"))) {
                keptLinks.push_back(l);
            }
        }
        links = std::move(keptLinks);
    }

    // ── moveNodes ───────────────────────────────────────────────────────────
    else if (op == "moveNodes") {
        if (!opObj.contains("positions") || !opObj["positions"].is_object()) {
            return makeOpError("invalid_op", "moveNodes requires object field 'positions'");
        }
        const std::string space = getStringOr(opObj, "space", "relative");
        if (space != "relative" && space != "absolute") {
            return makeOpError("invalid_op", "Unknown position space: " + space);
        }
        std::unordered_map<std::string, Point> targets;
        for (const auto& [nid, posVal] : opObj["positions"].items()) {
            const ResolveIdResult r = resolveEntityById(nodes, nid, "node");
            if (r.index < 0) {
                return makeOpError(r.error.code, r.error.message);
            }
            if (!posVal.is_object() || !posVal.contains("x") || !posVal.contains("y") ||
                !isFiniteNumber(posVal["x"]) || !isFiniteNumber(posVal["y"])) {
                return makeOpError("invalid_op", "Invalid node position for: " + r.canonicalId);
            }
            targets[r.canonicalId] = Point{posVal["x"].get<double>(), posVal["y"].get<double>()};
        }
        const auto absPos = (space == "absolute")
                                ? computeAbsolutePositions(nodes, targets)
                                : std::unordered_map<std::string, Point>{};
        for (auto& n : nodes) {
            const std::string nid = getStringOr(n, "id");
            const auto tIt = targets.find(nid);
            if (tIt == targets.end()) {
                continue;
            }
            if (!editableGeometry(n)) {
                return makeOpError("invalid_op", "Unsupported node geometry");
            }
            Point target = tIt->second;
            if (space == "absolute") {
                const std::string pid = parentIdOf(n);
                if (!pid.empty()) {
                    const auto pAbs = absPos.find(pid);
                    if (pAbs != absPos.end()) {
                        target.x -= pAbs->second.x;
                        target.y -= pAbs->second.y;
                    }
                }
            }
            if (!std::isfinite(target.x) || !std::isfinite(target.y)) {
                return makeOpError("invalid_op", "Computed relative node position is not finite for: " + nid);
            }
            setPosition(n, target);
        }
    }

    // ── renameNode / setComment / setCommentColor / setGroupColor ───────────
    else if (op == "renameNode" || op == "setComment" || op == "setCommentColor" || op == "setGroupColor") {
        const std::string id = getStringOr(opObj, "id");
        const ResolveIdResult r = resolveEntityById(nodes, id, "node");
        if (r.index < 0) {
            return makeOpError(r.error.code, r.error.message);
        }
        Ordered& node = nodes[static_cast<std::size_t>(r.index)];
        if (op == "renameNode") {
            if (!opObj.contains("title") || !opObj["title"].is_string()) {
                return makeOpError("invalid_op", "renameNode requires string 'title'");
            }
            if (isGroupNode(node)) {
                if (node.contains("data") && !node["data"].is_null() && !node["data"].is_object()) {
                    return makeOpError("invalid_op", "Unsupported node data container");
                }
                if (!node.contains("data") || !node["data"].is_object()) {
                    node["data"] = Ordered::object();
                }
                node["data"]["headline"] = opObj["title"];
            } else {
                if (hasMalformedUiProperties(node)) {
                    return makeOpError("invalid_op", "Unsupported node ui_properties container");
                }
                if (!node.contains("ui_properties") || !node["ui_properties"].is_object()) {
                    node["ui_properties"] = Ordered::object();
                }
                node["ui_properties"]["title"] = opObj["title"];
            }
        } else if (op == "setComment") {
            if (!isCommentNode(node)) {
                return makeOpError("invalid_op", "setComment requires a comment node");
            }
            if (!opObj.contains("value")) {
                return makeOpError("invalid_op", "setComment requires 'value'");
            }
            const Ordered& val = opObj["value"];
            const bool validLexical = val.is_object() && val.contains("root") && val["root"].is_object();
            if (!val.is_string() && !validLexical) {
                return makeOpError("invalid_op", "Comment must be markdown or Lexical JSON");
            }
            if (!node.contains("data") || !node["data"].is_object()) {
                node["data"] = Ordered::object();
            }
            node["data"]["comment"] = val;
        } else {
            const bool isGroup = (op == "setGroupColor");
            if (isGroup ? !isGroupNode(node) : !isCommentNode(node)) {
                return makeOpError("invalid_op", isGroup ? "setGroupColor requires a group node"
                                                         : "setCommentColor requires a comment node");
            }
            if (!opObj.contains("value")) {
                return makeOpError("invalid_op", "Color op requires 'value'");
            }
            const Ordered& val = opObj["value"];
            if (!val.is_null() && (!val.is_string() || !isHexColor6(val.get_ref<const std::string&>()))) {
                return makeOpError("invalid_op", "Invalid hex color (expected #RRGGBB or null)");
            }
            if (!node.contains("data") || !node["data"].is_object()) {
                node["data"] = Ordered::object();
            }
            node["data"][isGroup ? "group_color" : "comment_color"] = val;
        }
    }

    // ── setProperty / removeProperty ────────────────────────────────────────
    else if (op == "setProperty" || op == "removeProperty") {
        const std::string id = getStringOr(opObj, "id");
        const ResolveIdResult r = resolveEntityById(nodes, id, "node");
        if (r.index < 0) {
            return makeOpError(r.error.code, r.error.message);
        }
        const std::string propName = getStringOr(opObj, "name");
        if (propName.empty()) {
            return makeOpError("invalid_op", "Property op requires non-empty string 'name'");
        }
        if (op == "setProperty" && !opObj.contains("value")) {
            return makeOpError("invalid_op", "setProperty requires 'value'");
        }
        Ordered& node = nodes[static_cast<std::size_t>(r.index)];
        std::string storage = getStringOr(opObj, "storage");
        if (!storage.empty() && storage != "data" && storage != "dynamic_properties") {
            return makeOpError("invalid_op", "Invalid property storage: " + storage);
        }
        if (storage.empty()) {
            const bool inDyn = (node.contains("dynamic_inputs") && node["dynamic_inputs"].is_object() &&
                                node["dynamic_inputs"].contains(propName)) ||
                               (node.contains("dynamic_properties") && node["dynamic_properties"].is_object() &&
                                node["dynamic_properties"].contains(propName));
            const Ordered* contract = findContract(contracts, getStringOr(node, "type"));
            const bool inStatic = contract != nullptr && contractStaticInputTaken(*contract, propName);
            storage = (inDyn && !inStatic) ? "dynamic_properties" : "data";
        }
        if (node.contains(storage) && !node[storage].is_null() && !node[storage].is_object()) {
            return makeOpError("invalid_op", "Unsupported property container: " + storage);
        }
        if (op == "removeProperty") {
            // Do not create an empty container when removing a nonexistent property (ASTRA-DOC-CPP-165).
            if (storage == "data") {
                Ordered* container = getEffectiveDataContainerMutable(node, false);
                if (container == nullptr || !container->contains(propName)) {
                    result.changed = false;
                    return result;
                }
                container->erase(propName);
                if (propName == "code" && getStringOr(node, "type") == kCodeType) {
                    applyCodePortInference(node, edges, true);
                } else {
                    const std::string cKey = childGraphKey(node);
                    if (!cKey.empty() && propName == cKey) {
                        const Ordered prev = node;
                        node = withChildPorts(node, contracts);
                        removeStaleChildEdges(prev, node, edges);
                    }
                }
            } else {
                if (!node.contains(storage) || !node[storage].is_object() || !node[storage].contains(propName)) {
                    result.changed = false;
                    return result;
                }
                node[storage].erase(propName);
            }
        } else {
            // setProperty: update nested data.properties container in place when present (ASTRA-DOC-CPP-96).
            if (storage == "data") {
                const std::string cKey = childGraphKey(node);
                const bool isChildGraphProp = !cKey.empty() && propName == cKey;
                const Ordered prevChild = isChildGraphProp ? withChildPorts(node, contracts) : Ordered{};
                Ordered* container = getEffectiveDataContainerMutable(node, true);
                if (container == nullptr) {
                    return makeOpError("invalid_op", "Unsupported property container: data");
                }
                (*container)[propName] = opObj["value"];
                if (propName == "code" && getStringOr(node, "type") == kCodeType) {
                    applyCodePortInference(node, edges, true);
                } else if (isChildGraphProp) {
                    node = withChildPorts(node, contracts);
                    removeStaleChildEdges(prevChild, node, edges);
                }
            } else {
                if (!node.contains(storage) || !node[storage].is_object()) {
                    node[storage] = Ordered::object();
                }
                node[storage][propName] = opObj["value"];
            }
        }
    }

    // ── setNodeField ────────────────────────────────────────────────────────
    else if (op == "setNodeField") {
        const std::string id = getStringOr(opObj, "id");
        const ResolveIdResult r = resolveEntityById(nodes, id, "node");
        if (r.index < 0) {
            return makeOpError(r.error.code, r.error.message);
        }
        const std::string field = getStringOr(opObj, "field");
        const bool allowed = (field == "dynamic_properties" || field == "dynamic_inputs" ||
                              field == "dynamic_outputs" || field == "dynamic_output_correlation" ||
                              field == "ui_properties" || field == "parent_id");
        if (!allowed || !opObj.contains("value")) {
            return makeOpError("invalid_op", "Unsupported node field or missing value");
        }
        const Ordered& val = opObj["value"];
        if (field == "parent_id") {
            if (!val.is_null() && !val.is_string()) {
                return makeOpError("invalid_op", "parent_id must be a string or null");
            }
            if (val.is_string() && !val.get_ref<const std::string&>().empty()) {
                const ResolveIdResult parentRes = resolveEntityById(nodes, val.get_ref<const std::string&>(), "node");
                if (parentRes.index < 0) {
                    return makeOpError(parentRes.error.code, parentRes.error.message);
                }
                nodes[static_cast<std::size_t>(r.index)][field] = parentRes.canonicalId;
            } else {
                nodes[static_cast<std::size_t>(r.index)][field] = val;
            }
        } else if (!val.is_object()) {
            return makeOpError("invalid_op", "Node field '" + field + "' must be an object");
        } else {
            nodes[static_cast<std::size_t>(r.index)][field] = val;
        }
    }

    // ── setDisabled ─────────────────────────────────────────────────────────
    else if (op == "setDisabled") {
        if (!opObj.contains("ids") || !opObj["ids"].is_array() || opObj["ids"].empty() ||
            !opObj.contains("disabled") || !opObj["disabled"].is_boolean()) {
            return makeOpError("invalid_op", "setDisabled requires non-empty 'ids' and boolean 'disabled'");
        }
        const bool disabled = opObj["disabled"].get<bool>();
        std::unordered_map<std::string, const Ordered*> byId;
        std::unordered_map<std::string, std::vector<std::string>> children;
        for (const auto& n : nodes) {
            const std::string nid = getStringOr(n, "id");
            byId[nid] = &n;
            const std::string pid = parentIdOf(n);
            if (!pid.empty()) {
                children[pid].push_back(nid);
            }
        }
        std::unordered_set<std::string> selected;
        std::vector<std::string> groupQueue;
        for (const auto& idVal : opObj["ids"]) {
            if (!idVal.is_string()) {
                return makeOpError("not_found", "Unknown node ID in setDisabled");
            }
            const ResolveIdResult r = resolveEntityById(nodes, idVal.get_ref<const std::string&>(), "node");
            if (r.index < 0) {
                return makeOpError(r.error.code, r.error.message);
            }
            selected.insert(r.canonicalId);
            if (isGroupNode(*byId[r.canonicalId])) {
                groupQueue.push_back(r.canonicalId);
            }
        }
        std::unordered_set<std::string> expanded;
        while (!groupQueue.empty()) {
            std::string cur = std::move(groupQueue.back());
            groupQueue.pop_back();
            if (!expanded.insert(cur).second) {
                continue;
            }
            const auto chIt = children.find(cur);
            if (chIt != children.end()) {
                for (const auto& ch : chIt->second) {
                    selected.insert(ch);
                    if (isGroupNode(*byId[ch])) {
                        groupQueue.push_back(ch);
                    }
                }
            }
        }
        for (auto& n : nodes) {
            if (!selected.contains(getStringOr(n, "id")) || isGroupNode(n) || isCommentNode(n)) {
                continue;
            }
            if (hasMalformedUiProperties(n)) {
                return makeOpError("invalid_op", "Unsupported UI properties");
            }
            if (!n.contains("ui_properties") || !n["ui_properties"].is_object()) {
                n["ui_properties"] = Ordered::object();
            }
            n["ui_properties"]["bypassed"] = disabled;
        }
    }

    // ── paste ───────────────────────────────────────────────────────────────
    else if (op == "paste") {
        if (!opObj.contains("fragment") || !opObj["fragment"].is_object()) {
            return makeOpError("invalid_op", "paste requires object 'fragment'");
        }
        const Ordered& fragment = opObj["fragment"];
        if (auto err = validateGraph(fragment)) {
            return makeOpError(err->code, err->message);
        }
        double dx = 32.0;
        double dy = 32.0;
        if (opObj.contains("offset") && opObj["offset"].is_object()) {
            const auto& off = opObj["offset"];
            if (off.contains("x")) {
                if (!isFiniteNumber(off["x"])) {
                    return makeOpError("invalid_op", "paste offset.x must be finite");
                }
                dx = off["x"].get<double>();
            }
            if (off.contains("y")) {
                if (!isFiniteNumber(off["y"])) {
                    return makeOpError("invalid_op", "paste offset.y must be finite");
                }
                dy = off["y"].get<double>();
            }
        }
        const Ordered nodeOverrides = (opObj.contains("nodeIdOverrides") && opObj["nodeIdOverrides"].is_object())
                                          ? opObj["nodeIdOverrides"]
                                          : Ordered::object();
        const Ordered edgeOverrides = (opObj.contains("edgeIdOverrides") && opObj["edgeIdOverrides"].is_object())
                                          ? opObj["edgeIdOverrides"]
                                          : Ordered::object();
        const Ordered linkOverrides = (opObj.contains("linkIdOverrides") && opObj["linkIdOverrides"].is_object())
                                          ? opObj["linkIdOverrides"]
                                          : Ordered::object();

        std::unordered_map<std::string, std::string> mappedNodeIds;
        std::unordered_set<std::string> usedNodeIds;
        for (const auto& n : nodes) {
            usedNodeIds.insert(getStringOr(n, "id"));
        }
        for (const auto& n : fragment["nodes"]) {
            const std::string oldId = getStringOr(n, "id");
            std::string freshId;
            if (nodeOverrides.contains(oldId) && nodeOverrides[oldId].is_string() &&
                !nodeOverrides[oldId].get_ref<const std::string&>().empty()) {
                freshId = nodeOverrides[oldId].get<std::string>();
            } else {
                if (auto err = mintIdOrError(freshId)) {
                    return makeOpError(err->code, err->message);
                }
            }
            if (!usedNodeIds.insert(freshId).second) {
                return makeOpError("duplicate_id", "Pasted node ID already exists: " + freshId);
            }
            mappedNodeIds[oldId] = freshId;
            // Use separate namespaces for pasted nodes/edges/links so keys never collide (ASTRA-DOC-CPP-17).
            result.idMap["node:" + oldId] = freshId;
        }

        for (const auto& rawNode : fragment["nodes"]) {
            Ordered n = rawNode;
            const std::string oldId = getStringOr(n, "id");
            n["id"] = mappedNodeIds[oldId];
            const std::string oldParent = parentIdOf(n);
            if (!oldParent.empty() && mappedNodeIds.contains(oldParent)) {
                n["parent_id"] = mappedNodeIds[oldParent];
            } else {
                if (hasMalformedUiProperties(n)) {
                    return makeOpError("invalid_op", "Unsupported pasted geometry");
                }
                const Point pos = positionOf(n);
                const double nx = pos.x + dx;
                const double ny = pos.y + dy;
                if (!std::isfinite(nx) || !std::isfinite(ny)) {
                    return makeOpError("invalid_op", "Computed pasted node position is not finite");
                }
                setPosition(n, Point{nx, ny});
            }
            nodes.push_back(std::move(n));
        }

        std::unordered_set<std::string> usedEdgeIds;
        Ordered combinedEdges = edges;
        for (const auto& e : edges) {
            const std::string eid = getStringOr(e, "id");
            if (!eid.empty()) {
                usedEdgeIds.insert(eid);
            }
        }
        Ordered pastedEdges = Ordered::array();
        std::size_t edgeIdx = 0;
        for (const auto& rawEdge : fragment["edges"]) {
            Ordered e = rawEdge;
            const std::string oldEdgeId = getStringOr(e, "id");
            std::string freshEdgeId;
            if (!oldEdgeId.empty() && edgeOverrides.contains(oldEdgeId) && edgeOverrides[oldEdgeId].is_string() &&
                !edgeOverrides[oldEdgeId].get_ref<const std::string&>().empty()) {
                freshEdgeId = edgeOverrides[oldEdgeId].get<std::string>();
            } else {
                if (auto err = mintIdOrError(freshEdgeId)) {
                    return makeOpError(err->code, err->message);
                }
            }
            if (!usedEdgeIds.insert(freshEdgeId).second) {
                return makeOpError("duplicate_id", "Pasted edge ID already exists: " + freshEdgeId);
            }
            const std::string src = mappedNodeIds[getStringOr(e, "source")];
            const std::string tgt = mappedNodeIds[getStringOr(e, "target")];
            const std::string srcHandle = getStringOr(e, "sourceHandle");
            const std::string tgtHandle = getStringOr(e, "targetHandle");
            e["id"] = freshEdgeId;
            e["source"] = src;
            e["target"] = tgt;
            const bool control = isControlEdge(e);

            // Validate remapped connection tuple against surviving + already-staged pasted edges (ASTRA-DOC-CPP-95).
            const int tgtIdx = findNodeIndex(nodes, tgt);
            const bool collects = (tgtIdx >= 0) &&
                                  portCollectsEdges(nodes[static_cast<std::size_t>(tgtIdx)], tgtHandle, control, contracts);
            for (const auto& existing : combinedEdges) {
                if (getStringOr(existing, "source") == src &&
                    getStringOr(existing, "sourceHandle") == srcHandle &&
                    getStringOr(existing, "target") == tgt &&
                    getStringOr(existing, "targetHandle") == tgtHandle) {
                    return makeOpError("duplicate_edge", "Pasted connection duplicates an existing edge");
                }
                if (!collects &&
                    getStringOr(existing, "target") == tgt &&
                    getStringOr(existing, "targetHandle") == tgtHandle) {
                    return makeOpError("duplicate_edge", "Pasted connection conflicts with an existing scalar input edge");
                }
            }

            if (wouldCreateCycle(nodes, combinedEdges, src, tgt, tgtHandle, control, contracts)) {
                return makeOpError("cycle_detected", "Pasted connection creates a cycle");
            }
            std::string mapKey = !oldEdgeId.empty()
                                     ? ("edge:" + oldEdgeId)
                                     : ("edge:#" + std::to_string(edgeIdx));
            std::size_t suffix = 0;
            while (result.idMap.contains(mapKey)) {
                mapKey = "edge:#" + std::to_string(edgeIdx) + ":" + std::to_string(++suffix);
            }
            result.idMap[mapKey] = freshEdgeId;
            combinedEdges.push_back(e);
            pastedEdges.push_back(std::move(e));
            ++edgeIdx;
        }
        for (auto& pe : pastedEdges) {
            edges.push_back(std::move(pe));
        }

        if (fragment.contains("links") && fragment["links"].is_array() && !fragment["links"].empty()) {
            std::unordered_set<std::string> usedLinkIds;
            for (const auto& l : links) {
                usedLinkIds.insert(getStringOr(l, "id"));
            }
            std::size_t linkIdx = 0;
            for (const auto& rawLink : fragment["links"]) {
                Ordered l = rawLink;
                const std::string oldLinkId = getStringOr(l, "id");
                std::string freshLinkId;
                if (!oldLinkId.empty() && linkOverrides.contains(oldLinkId) && linkOverrides[oldLinkId].is_string() &&
                    !linkOverrides[oldLinkId].get_ref<const std::string&>().empty()) {
                    freshLinkId = linkOverrides[oldLinkId].get<std::string>();
                } else {
                    if (auto err = mintIdOrError(freshLinkId)) {
                        return makeOpError(err->code, err->message);
                    }
                }
                if (!usedLinkIds.insert(freshLinkId).second) {
                    return makeOpError("duplicate_id", "Pasted link ID already exists: " + freshLinkId);
                }
                l["id"] = freshLinkId;
                l["source"] = mappedNodeIds[getStringOr(l, "source")];
                l["target"] = mappedNodeIds[getStringOr(l, "target")];
                std::string mapKey = !oldLinkId.empty()
                                         ? ("link:" + oldLinkId)
                                         : ("link:#" + std::to_string(linkIdx));
                std::size_t suffix = 0;
                while (result.idMap.contains(mapKey)) {
                    mapKey = "link:#" + std::to_string(linkIdx) + ":" + std::to_string(++suffix);
                }
                result.idMap[mapKey] = freshLinkId;
                links.push_back(std::move(l));
                ++linkIdx;
            }
            keepLinks = true;
        }
    }

    // ── addEdge ─────────────────────────────────────────────────────────────
    else if (op == "addEdge") {
        if (!opObj.contains("edge") || !opObj["edge"].is_object()) {
            return makeOpError("invalid_op", "addEdge requires object field 'edge'");
        }
        Ordered edge = opObj["edge"];
        const std::string source = getStringOr(edge, "source");
        const std::string target = getStringOr(edge, "target");
        const std::string sourceHandle = getStringOr(edge, "sourceHandle");
        const std::string targetHandle = getStringOr(edge, "targetHandle");
        if (source.empty() || target.empty() || sourceHandle.empty() || targetHandle.empty()) {
            return makeOpError("invalid_op", "addEdge requires source, sourceHandle, target, targetHandle");
        }
        if (source == target) {
            return makeOpError("self_connection", "Self connections are unsupported");
        }
        const ResolveIdResult srcRes = resolveEntityById(nodes, source, "node");
        if (srcRes.index < 0) {
            return makeOpError(srcRes.error.code, srcRes.error.message);
        }
        const ResolveIdResult tgtRes = resolveEntityById(nodes, target, "node");
        if (tgtRes.index < 0) {
            return makeOpError(tgtRes.error.code, tgtRes.error.message);
        }
        const std::string srcId = srcRes.canonicalId;
        const std::string tgtId = tgtRes.canonicalId;
        if (srcId == tgtId) {
            return makeOpError("self_connection", "Self connections are unsupported");
        }
        edge["source"] = srcId;
        edge["target"] = tgtId;

        // Exact duplicate edge is an idempotent no-op (changed: false).
        for (const auto& existing : edges) {
            if (getStringOr(existing, "source") == srcId &&
                getStringOr(existing, "sourceHandle") == sourceHandle &&
                getStringOr(existing, "target") == tgtId &&
                getStringOr(existing, "targetHandle") == targetHandle) {
                result.changed = false;
                const std::string existingId = getStringOr(existing, "id");
                if (!existingId.empty()) {
                    result.idMap["edge"] = existingId;
                }
                return result;
            }
        }

        const Ordered& srcNode = nodes[static_cast<std::size_t>(srcRes.index)];
        Ordered& tgtNode = nodes[static_cast<std::size_t>(tgtRes.index)];
        const std::string srcType = getStringOr(srcNode, "type");
        const std::string tgtType = getStringOr(tgtNode, "type");
        const Ordered* srcContract = findContract(contracts, srcType);
        const Ordered* tgtContract = findContract(contracts, tgtType);
        if (srcContract == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for source type: " + srcType);
        }
        if (tgtContract == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for target type: " + tgtType);
        }

        const bool control = isControlEdge(edge);
        bool willDeclareDynamic = false;
        Ordered declaredSourceType = makeAnyTypeMeta();
        if (control) {
            if (getStringOr(edge, "edge_type") != "control" ||
                sourceHandle != "__control__" || targetHandle != "__control__" ||
                !srcType.starts_with("nodetool.agents.")) {
                return makeOpError("invalid_edge", "Invalid Agent control connection");
            }
        } else {
            const std::string edgeType = getStringOr(edge, "edge_type");
            if (!edgeType.empty() && edgeType != "data") {
                return makeOpError("invalid_edge", "Unsupported edge_type: " + edgeType);
            }
            const auto outType = resolvePortType(srcNode, sourceHandle, true, contracts);
            if (!outType.has_value() || getStringOr(*outType, "type").empty()) {
                return makeOpError("unknown_port", "Unknown source output port: " + sourceHandle);
            }
            auto inType = resolvePortType(tgtNode, targetHandle, false, contracts);
            if (!inType.has_value()) {
                if (canDeclareDynamicInput(tgtNode, *tgtContract, targetHandle)) {
                    if (!contractAllowsDynamicSlotType(*tgtContract, *outType)) {
                        return makeOpError("disallowed_slot_type", "Dynamic input type is not allowed by node metadata");
                    }
                    willDeclareDynamic = true;
                    declaredSourceType = *outType;
                    inType = makeAnyTypeMeta();
                } else {
                    return makeOpError("unknown_port", "Unknown target input port: " + targetHandle);
                }
            }
            if (!connectionTypesCompatible(*outType, *inType)) {
                return makeOpError("incompatible_port_types", "Incompatible port types");
            }
        }

        // Determine collectsEdges before mutating edges
        const bool collects = portCollectsEdges(tgtNode, targetHandle, control, contracts);
        Ordered nextEdges = Ordered::array();
        if (!collects) {
            for (const auto& existing : edges) {
                if (getStringOr(existing, "target") == tgtId &&
                    getStringOr(existing, "targetHandle") == targetHandle) {
                    continue;
                }
                nextEdges.push_back(existing);
            }
        } else {
            nextEdges = edges;
        }

        if (wouldCreateCycle(nodes, nextEdges, srcId, tgtId, targetHandle, control, contracts)) {
            return makeOpError("cycle_detected", "Connection creates a cycle");
        }

        std::string edgeId = getStringOr(edge, "id");
        if (edgeId.empty()) {
            if (auto err = mintIdOrError(edgeId)) {
                return makeOpError(err->code, err->message);
            }
            edge["id"] = edgeId;
            result.idMap["edge"] = edgeId;
        } else if (findEdgeIndex(nextEdges, edgeId) >= 0) {
            return makeOpError("duplicate_id", "Edge ID already exists: " + edgeId);
        }

        nextEdges.push_back(std::move(edge));
        edges = std::move(nextEdges);

        if (willDeclareDynamic) {
            declareDynamicInput(tgtNode, targetHandle, declaredSourceType);
        }
        if (!control) {
            exposeConnectedInput(tgtNode, targetHandle, *tgtContract);
        }
    }

    // ── removeEdge ──────────────────────────────────────────────────────────
    else if (op == "removeEdge") {
        const std::string id = getStringOr(opObj, "id");
        const ResolveIdResult r = resolveEntityById(edges, id, "edge");
        if (r.index < 0) {
            return makeOpError(r.error.code, r.error.message);
        }
        Ordered kept = Ordered::array();
        for (std::size_t i = 0; i < edges.size(); ++i) {
            if (static_cast<int>(i) != r.index) {
                kept.push_back(edges[i]);
            }
        }
        edges = std::move(kept);
    }

    // ── reconnectEdge ───────────────────────────────────────────────────────
    else if (op == "reconnectEdge") {
        const std::string id = getStringOr(opObj, "id");
        const ResolveIdResult edgeRes = resolveEntityById(edges, id, "edge");
        if (edgeRes.index < 0) {
            return makeOpError(edgeRes.error.code, edgeRes.error.message);
        }
        const int idx = edgeRes.index;
        if (!opObj.contains("connection") || !opObj["connection"].is_object()) {
            return makeOpError("invalid_op", "reconnectEdge requires object 'connection'");
        }
        const Ordered& conn = opObj["connection"];
        const std::string source = getStringOr(conn, "source");
        const std::string target = getStringOr(conn, "target");
        const std::string sourceHandle = getStringOr(conn, "sourceHandle");
        const std::string targetHandle = getStringOr(conn, "targetHandle");
        if (source.empty() || target.empty() || sourceHandle.empty() || targetHandle.empty()) {
            return makeOpError("invalid_op", "reconnectEdge requires source, sourceHandle, target, targetHandle");
        }
        const ResolveIdResult srcRes = resolveEntityById(nodes, source, "node");
        if (srcRes.index < 0) {
            return makeOpError(srcRes.error.code, srcRes.error.message);
        }
        const ResolveIdResult tgtRes = resolveEntityById(nodes, target, "node");
        if (tgtRes.index < 0) {
            return makeOpError(tgtRes.error.code, tgtRes.error.message);
        }
        const std::string srcId = srcRes.canonicalId;
        const std::string tgtId = tgtRes.canonicalId;
        Ordered updatedEdge = edges[static_cast<std::size_t>(idx)];
        if (getStringOr(updatedEdge, "source") == srcId &&
            getStringOr(updatedEdge, "target") == tgtId &&
            getStringOr(updatedEdge, "sourceHandle") == sourceHandle &&
            getStringOr(updatedEdge, "targetHandle") == targetHandle) {
            result.changed = false;
            return result;
        }
        if (srcId == tgtId) {
            return makeOpError("self_connection", "Self connections are unsupported");
        }

        // Detect an existing exact connection tuple BEFORE scalar replacement (ASTRA-DOC-CPP-94).
        for (std::size_t i = 0; i < edges.size(); ++i) {
            if (static_cast<int>(i) == idx) {
                continue;
            }
            const Ordered& existing = edges[i];
            if (getStringOr(existing, "source") == srcId &&
                getStringOr(existing, "target") == tgtId &&
                getStringOr(existing, "sourceHandle") == sourceHandle &&
                getStringOr(existing, "targetHandle") == targetHandle) {
                result.changed = false;
                const std::string existingId = getStringOr(existing, "id");
                if (!existingId.empty()) {
                    result.idMap["edge"] = existingId;
                }
                return result;
            }
        }

        const Ordered& srcNode = nodes[static_cast<std::size_t>(srcRes.index)];
        Ordered& tgtNode = nodes[static_cast<std::size_t>(tgtRes.index)];
        const std::string srcType = getStringOr(srcNode, "type");
        const std::string tgtType = getStringOr(tgtNode, "type");
        const Ordered* srcContract = findContract(contracts, srcType);
        const Ordered* tgtContract = findContract(contracts, tgtType);
        if (srcContract == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for source type: " + srcType);
        }
        if (tgtContract == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for target type: " + tgtType);
        }

        updatedEdge["source"] = srcId;
        updatedEdge["target"] = tgtId;
        updatedEdge["sourceHandle"] = sourceHandle;
        updatedEdge["targetHandle"] = targetHandle;

        const bool control = isControlEdge(updatedEdge);
        bool willDeclareDynamic = false;
        Ordered declaredSourceType = makeAnyTypeMeta();
        if (control) {
            if (getStringOr(updatedEdge, "edge_type") != "control" ||
                sourceHandle != "__control__" || targetHandle != "__control__" ||
                !srcType.starts_with("nodetool.agents.")) {
                return makeOpError("invalid_edge", "Invalid Agent control connection");
            }
        } else {
            const auto outType = resolvePortType(srcNode, sourceHandle, true, contracts);
            if (!outType.has_value() || getStringOr(*outType, "type").empty()) {
                return makeOpError("unknown_port", "Unknown source output port: " + sourceHandle);
            }
            auto inType = resolvePortType(tgtNode, targetHandle, false, contracts);
            if (!inType.has_value()) {
                if (canDeclareDynamicInput(tgtNode, *tgtContract, targetHandle)) {
                    if (!contractAllowsDynamicSlotType(*tgtContract, *outType)) {
                        return makeOpError("disallowed_slot_type", "Dynamic input type is not allowed by node metadata");
                    }
                    willDeclareDynamic = true;
                    declaredSourceType = *outType;
                    inType = makeAnyTypeMeta();
                } else {
                    return makeOpError("unknown_port", "Unknown target input port: " + targetHandle);
                }
            }
            if (!connectionTypesCompatible(*outType, *inType)) {
                return makeOpError("incompatible_port_types", "Incompatible port types");
            }
        }

        const bool collects = portCollectsEdges(tgtNode, targetHandle, control, contracts);
        std::unordered_set<std::size_t> replaced;
        Ordered remaining = Ordered::array();
        for (std::size_t i = 0; i < edges.size(); ++i) {
            if (static_cast<int>(i) == idx) {
                continue;
            }
            const Ordered& existing = edges[i];
            if (!collects && getStringOr(existing, "target") == tgtId &&
                getStringOr(existing, "targetHandle") == targetHandle) {
                replaced.insert(i);
                continue;
            }
            remaining.push_back(existing);
        }

        if (wouldCreateCycle(nodes, remaining, srcId, tgtId, targetHandle, control, contracts)) {
            return makeOpError("cycle_detected", "Connection creates a cycle");
        }

        Ordered nextEdges = Ordered::array();
        for (std::size_t i = 0; i < edges.size(); ++i) {
            if (static_cast<int>(i) == idx) {
                nextEdges.push_back(std::move(updatedEdge));
            } else if (!replaced.contains(i)) {
                nextEdges.push_back(edges[i]);
            }
        }
        edges = std::move(nextEdges);

        if (willDeclareDynamic) {
            declareDynamicInput(tgtNode, targetHandle, declaredSourceType);
        }
        if (!control) {
            exposeConnectedInput(tgtNode, targetHandle, *tgtContract);
        }
    }

    // ── insertReroute ───────────────────────────────────────────────────────
    else if (op == "insertReroute") {
        const std::string id = getStringOr(opObj, "id");
        const ResolveIdResult edgeRes = resolveEntityById(edges, id, "edge");
        if (edgeRes.index < 0) {
            return makeOpError(edgeRes.error.code, edgeRes.error.message);
        }
        const int edgeIdx = edgeRes.index;
        if (!opObj.contains("position") || !opObj["position"].is_object() ||
            !opObj["position"].contains("x") || !opObj["position"].contains("y") ||
            !isFiniteNumber(opObj["position"]["x"]) || !isFiniteNumber(opObj["position"]["y"])) {
            return makeOpError("invalid_op", "insertReroute requires finite position {x, y}");
        }
        const Ordered original = edges[static_cast<std::size_t>(edgeIdx)];
        if (isControlEdge(original)) {
            return makeOpError("invalid_edge", "Reroutes cannot split control edges");
        }
        const Ordered* rerouteContract = findContract(contracts, kRerouteType);
        if (rerouteContract == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for nodetool.control.Reroute");
        }
        const int srcIdx = findNodeIndex(nodes, getStringOr(original, "source"));
        const int tgtIdx = findNodeIndex(nodes, getStringOr(original, "target"));
        if (srcIdx < 0 || tgtIdx < 0) {
            return makeOpError("not_found", "Unknown edge endpoint");
        }
        const Ordered& srcNode = nodes[static_cast<std::size_t>(srcIdx)];
        const Ordered& tgtNode = nodes[static_cast<std::size_t>(tgtIdx)];
        if (findContract(contracts, getStringOr(srcNode, "type")) == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for source type: " + getStringOr(srcNode, "type"));
        }
        if (findContract(contracts, getStringOr(tgtNode, "type")) == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for target type: " + getStringOr(tgtNode, "type"));
        }

        // Verify canonical Reroute ports (input_value: any, output: any)
        Ordered probe = Ordered::object();
        probe["id"] = "__probe__";
        probe["type"] = std::string(kRerouteType);
        const auto rIn = resolvePortType(probe, "input_value", false, contracts);
        const auto rOut = resolvePortType(probe, "output", true, contracts);
        if (!rIn.has_value() || !rOut.has_value() ||
            getStringOr(*rIn, "type") != "any" || getStringOr(*rOut, "type") != "any") {
            return makeOpError("invalid_contract", "Reroute contract requires input_value:any and output:any");
        }

        // Validate original edge endpoints and acyclicity before introducing any passthrough
        const auto origOut = resolvePortType(srcNode, getStringOr(original, "sourceHandle"), true, contracts);
        const auto origIn = resolvePortType(tgtNode, getStringOr(original, "targetHandle"), false, contracts);
        if (!origOut.has_value() || !origIn.has_value() || !connectionTypesCompatible(*origOut, *origIn)) {
            return makeOpError("incompatible_port_types", "Original edge endpoints are incompatible");
        }
        Ordered remaining = Ordered::array();
        for (std::size_t i = 0; i < edges.size(); ++i) {
            if (static_cast<int>(i) != edgeIdx) {
                remaining.push_back(edges[i]);
            }
        }
        if (wouldCreateCycle(
                nodes, remaining, getStringOr(original, "source"), getStringOr(original, "target"),
                getStringOr(original, "targetHandle"), false, contracts)) {
            return makeOpError("cycle_detected", "Connection creates a cycle");
        }

        std::string rerouteId = getStringOr(opObj, "rerouteId");
        if (rerouteId.empty()) {
            if (auto err = mintIdOrError(rerouteId)) {
                return makeOpError(err->code, err->message);
            }
        }
        if (findNodeIndex(nodes, rerouteId) >= 0) {
            return makeOpError("duplicate_id", "Reroute node ID already exists: " + rerouteId);
        }

        std::string upstreamEdgeId = getStringOr(opObj, "upstreamEdgeId");
        if (upstreamEdgeId.empty()) {
            if (auto err = mintIdOrError(upstreamEdgeId)) {
                return makeOpError(err->code, err->message);
            }
        }
        if (findEdgeIndex(edges, upstreamEdgeId) >= 0) {
            return makeOpError("duplicate_id", "Upstream edge ID already exists: " + upstreamEdgeId);
        }

        Ordered rerouteNode = Ordered::object();
        rerouteNode["id"] = rerouteId;
        rerouteNode["type"] = std::string(kRerouteType);
        Ordered rData = Ordered::object();
        const auto rPropsIt = rerouteContract->find("properties");
        if (rPropsIt != rerouteContract->end() && rPropsIt->is_array()) {
            for (const auto& prop : *rPropsIt) {
                const std::string pname = getStringOr(prop, "name");
                if (!pname.empty() && prop.contains("default")) {
                    rData[pname] = prop["default"];
                }
            }
        }
        rerouteNode["data"] = std::move(rData);
        setPosition(rerouteNode, Point{opObj["position"]["x"].get<double>(), opObj["position"]["y"].get<double>()});
        nodes.push_back(std::move(rerouteNode));

        Ordered upstream = Ordered::object();
        upstream["id"] = upstreamEdgeId;
        upstream["source"] = original["source"];
        upstream["sourceHandle"] = original["sourceHandle"];
        upstream["target"] = rerouteId;
        upstream["targetHandle"] = "input_value";
        upstream["edge_type"] = "data";

        Ordered downstream = original;
        downstream["source"] = rerouteId;
        downstream["sourceHandle"] = "output";

        // Update downstream in-place and append upstream so applyDelta(forwardDelta) matches byte-for-byte.
        edges[static_cast<std::size_t>(edgeIdx)] = std::move(downstream);
        edges.push_back(std::move(upstream));

        result.idMap["reroute"] = rerouteId;
        result.idMap["upstreamEdge"] = upstreamEdgeId;
    }

    // ── addLink / linkNodes ─────────────────────────────────────────────────
    else if (op == "addLink" || op == "linkNodes") {
        Ordered rawLink = Ordered::object();
        if (op == "addLink") {
            if (!opObj.contains("link") || !opObj["link"].is_object()) {
                return makeOpError("invalid_op", "addLink requires object field 'link'");
            }
            rawLink = opObj["link"];
        } else {
            if (!opObj.contains("ids") || !opObj["ids"].is_array() || opObj["ids"].size() != 2U ||
                !opObj["ids"][0].is_string() || !opObj["ids"][1].is_string()) {
                return makeOpError("invalid_op", "linkNodes requires exactly two node IDs");
            }
            std::string firstId = opObj["ids"][0].get<std::string>();
            std::string secondId = opObj["ids"][1].get<std::string>();
            if (firstId == secondId) {
                return makeOpError("invalid_op", "linkNodes requires two different nodes");
            }
            const ResolveIdResult r1 = resolveEntityById(nodes, firstId, "node");
            if (r1.index < 0) {
                return makeOpError(r1.error.code, r1.error.message);
            }
            const ResolveIdResult r2 = resolveEntityById(nodes, secondId, "node");
            if (r2.index < 0) {
                return makeOpError(r2.error.code, r2.error.message);
            }
            firstId = r1.canonicalId;
            secondId = r2.canonicalId;
            if (firstId == secondId) {
                return makeOpError("invalid_op", "linkNodes requires two different nodes");
            }
            const Point a = positionOf(nodes[static_cast<std::size_t>(r1.index)]);
            const Point b = positionOf(nodes[static_cast<std::size_t>(r2.index)]);
            if (a.x > b.x || (a.x == b.x && (a.y > b.y || (a.y == b.y && firstId > secondId)))) {
                std::swap(firstId, secondId);
            }
            rawLink["source"] = firstId;
            rawLink["target"] = secondId;
            if (opObj.contains("id")) {
                rawLink["id"] = opObj["id"];
            }
            if (opObj.contains("label")) {
                rawLink["label"] = opObj["label"];
            }
            if (opObj.contains("kind")) {
                rawLink["kind"] = opObj["kind"];
            }
        }

        if (rawLink.contains("id") && !rawLink["id"].is_null() && !rawLink["id"].is_string()) {
            return makeOpError("invalid_op", "Link ID must be a string");
        }
        const std::string rawSource = getStringOr(rawLink, "source");
        const std::string rawTarget = getStringOr(rawLink, "target");
        if (rawSource.empty() || rawTarget.empty()) {
            return makeOpError("invalid_op", "Link requires two existing different nodes");
        }
        const ResolveIdResult srcRes = resolveEntityById(nodes, rawSource, "node");
        if (srcRes.index < 0) {
            return makeOpError(srcRes.error.code, srcRes.error.message);
        }
        const ResolveIdResult tgtRes = resolveEntityById(nodes, rawTarget, "node");
        if (tgtRes.index < 0) {
            return makeOpError(tgtRes.error.code, tgtRes.error.message);
        }
        const std::string& source = srcRes.canonicalId;
        const std::string& target = tgtRes.canonicalId;
        if (source == target) {
            return makeOpError("invalid_op", "Link requires two existing different nodes");
        }
        rawLink["source"] = source;
        rawLink["target"] = target;
        for (const char* f : {"label", "kind"}) {
            if (!rawLink.contains(f)) {
                rawLink[f] = nullptr;
            } else if (!rawLink[f].is_null() && !rawLink[f].is_string()) {
                return makeOpError("invalid_op", "Link label and kind must be strings or null");
            }
        }
        const auto kindStr = [](const Ordered& l) -> std::optional<std::string> {
            const auto it = l.find("kind");
            if (it != l.end() && it->is_string()) {
                return it->get<std::string>();
            }
            return std::nullopt;
        };
        const auto reqKind = kindStr(rawLink);
        for (const auto& existing : links) {
            if (getStringOr(existing, "source") == source &&
                getStringOr(existing, "target") == target &&
                kindStr(existing) == reqKind) {
                result.changed = false;
                result.idMap["link"] = getStringOr(existing, "id");
                return result;
            }
        }
        std::string linkId = getStringOr(rawLink, "id");
        if (linkId.empty()) {
            if (auto err = mintIdOrError(linkId)) {
                return makeOpError(err->code, err->message);
            }
            rawLink["id"] = linkId;
        }
        if (findLinkIndex(links, linkId) >= 0) {
            return makeOpError("duplicate_id", "Link ID already exists: " + linkId);
        }
        result.idMap["link"] = linkId;
        links.push_back(std::move(rawLink));
        keepLinks = true;
    }

    // ── removeLink ──────────────────────────────────────────────────────────
    else if (op == "removeLink") {
        const std::string id = getStringOr(opObj, "id");
        const ResolveIdResult r = resolveEntityById(links, id, "link");
        if (r.index < 0) {
            return makeOpError(r.error.code, r.error.message);
        }
        Ordered kept = Ordered::array();
        for (std::size_t i = 0; i < links.size(); ++i) {
            if (static_cast<int>(i) != r.index) {
                kept.push_back(links[i]);
            }
        }
        links = std::move(kept);
    }

    // ── groupNodes / ungroupNodes / detachNodes ─────────────────────────────
    else if (op == "groupNodes" || op == "ungroupNodes" || op == "detachNodes") {
        if (!opObj.contains("ids") || !opObj["ids"].is_array() || opObj["ids"].empty()) {
            return makeOpError("invalid_op", op + " requires non-empty array 'ids'");
        }
        std::unordered_map<std::string, std::size_t> indexById;
        for (std::size_t i = 0; i < nodes.size(); ++i) {
            indexById[getStringOr(nodes[i], "id")] = i;
        }
        std::unordered_set<std::string> selected;
        for (const auto& idVal : opObj["ids"]) {
            if (!idVal.is_string()) {
                return makeOpError("not_found", "Unknown node ID in " + op);
            }
            const ResolveIdResult r = resolveEntityById(nodes, idVal.get_ref<const std::string&>(), "node");
            if (r.index < 0) {
                return makeOpError(r.error.code, r.error.message);
            }
            selected.insert(r.canonicalId);
        }
        const auto absPos = computeAbsolutePositions(nodes);

        if (op == "groupNodes") {
            // Resolve `sizes` keys through the shared ID resolver so 12-char hex prefixes match canonical IDs.
            std::unordered_map<std::string, std::pair<double, double>> measuredSizes;
            if (opObj.contains("sizes")) {
                if (!opObj["sizes"].is_object()) {
                    return makeOpError("invalid_op", "groupNodes sizes must be an object");
                }
                for (const auto& [nid, sz] : opObj["sizes"].items()) {
                    const ResolveIdResult r = resolveEntityById(nodes, nid, "node");
                    if (r.index < 0) {
                        return makeOpError(r.error.code, r.error.message);
                    }
                    if (!sz.is_object() ||
                        !sz.contains("width") || !sz.contains("height") ||
                        !isFiniteNumber(sz["width"]) || !isFiniteNumber(sz["height"]) ||
                        sz["width"].get<double>() <= 0.0 || sz["height"].get<double>() <= 0.0) {
                        return makeOpError("invalid_op", "Invalid groupNodes size for: " + r.canonicalId);
                    }
                    measuredSizes[r.canonicalId] = {sz["width"].get<double>(), sz["height"].get<double>()};
                }
            }

            // Keep only selected roots (exclude selected nodes that have a selected ancestor)
            std::unordered_set<std::string> roots;
            double left = std::numeric_limits<double>::infinity();
            double top = std::numeric_limits<double>::infinity();
            double right = -std::numeric_limits<double>::infinity();
            double bottom = -std::numeric_limits<double>::infinity();

            for (const auto& selId : selected) {
                bool beneath = false;
                std::string cur = parentIdOf(nodes[indexById[selId]]);
                while (!cur.empty()) {
                    if (selected.contains(cur)) {
                        beneath = true;
                        break;
                    }
                    const auto curIt = indexById.find(cur);
                    if (curIt == indexById.end()) {
                        break;
                    }
                    cur = parentIdOf(nodes[curIt->second]);
                }
                if (beneath) {
                    continue;
                }
                const Ordered& node = nodes[indexById[selId]];
                if (!editableGeometry(node)) {
                    return makeOpError("invalid_op", "Unsupported node geometry");
                }
                roots.insert(selId);
                const Point pos = absPos.at(selId);
                double width = isGroupNode(node) ? 400.0 : isCommentNode(node) ? 300.0 : 280.0;
                double height = isGroupNode(node) ? 300.0 : isCommentNode(node) ? 160.0 : 100.0;
                const auto mIt = measuredSizes.find(selId);
                if (mIt != measuredSizes.end()) {
                    width = mIt->second.first;
                    height = mIt->second.second;
                } else if (node.contains("ui_properties") && node["ui_properties"].is_object()) {
                    const Ordered& ui = node["ui_properties"];
                    if (ui.contains("width") && isFiniteNumber(ui["width"]) && ui["width"].get<double>() > 0.0) {
                        width = ui["width"].get<double>();
                    }
                    if (ui.contains("height") && isFiniteNumber(ui["height"]) && ui["height"].get<double>() > 0.0) {
                        height = ui["height"].get<double>();
                    }
                }
                left = std::min(left, pos.x);
                top = std::min(top, pos.y);
                right = std::max(right, pos.x + width + 40.0);
                bottom = std::max(bottom, pos.y + height + 50.0);
            }

            std::string groupId = getStringOr(opObj, "id");
            if (groupId.empty()) {
                if (auto err = mintIdOrError(groupId)) {
                    return makeOpError(err->code, err->message);
                }
            }
            if (indexById.contains(groupId)) {
                return makeOpError("duplicate_id", "Group node ID already exists: " + groupId);
            }
            const std::string title = getStringOr(opObj, "title", "Group");
            const Point origin{left - 20.0, top - 50.0};

            Ordered groupNode = Ordered::object();
            groupNode["id"] = groupId;
            groupNode["type"] = std::string(kGroupType);
            Ordered gData = Ordered::object();
            gData["headline"] = title;
            groupNode["data"] = std::move(gData);
            Ordered gUi = Ordered::object();
            gUi["title"] = title;
            gUi["width"] = std::max(right - left + 40.0, 200.0);
            gUi["height"] = std::max(bottom - top + 40.0, 200.0);
            groupNode["ui_properties"] = std::move(gUi);
            setPosition(groupNode, origin);

            // Insert group node right before its first child so parent precedes children
            // and applyDelta(forwardDelta) reproduces identical order.
            Ordered nextNodes = Ordered::array();
            bool insertedGroup = false;
            for (const auto& existing : nodes) {
                const std::string eid = getStringOr(existing, "id");
                if (roots.contains(eid)) {
                    if (!insertedGroup) {
                        nextNodes.push_back(std::move(groupNode));
                        insertedGroup = true;
                    }
                    Ordered moved = existing;
                    moved["parent_id"] = groupId;
                    const Point childAbs = absPos.at(eid);
                    const double relX = childAbs.x - origin.x;
                    const double relY = childAbs.y - origin.y;
                    if (!std::isfinite(relX) || !std::isfinite(relY)) {
                        return makeOpError("invalid_op", "Computed relative node position is not finite");
                    }
                    setPosition(moved, Point{relX, relY});
                    nextNodes.push_back(std::move(moved));
                } else {
                    nextNodes.push_back(existing);
                }
            }
            if (!insertedGroup) {
                nextNodes.push_back(std::move(groupNode));
            }
            nodes = std::move(nextNodes);
            result.idMap["group"] = groupId;
        } else if (op == "detachNodes") {
            bool anyMoved = false;
            for (auto& existing : nodes) {
                const std::string eid = getStringOr(existing, "id");
                if (selected.contains(eid) && !parentIdOf(existing).empty()) {
                    if (!editableGeometry(existing)) {
                        return makeOpError("invalid_op", "Unsupported node geometry");
                    }
                    existing.erase("parent_id");
                    setPosition(existing, absPos.at(eid));
                    anyMoved = true;
                }
            }
            result.changed = anyMoved;
        } else {
            // ungroupNodes
            for (const auto& selId : selected) {
                if (!isGroupNode(nodes[indexById[selId]])) {
                    return makeOpError("invalid_op", "ungroupNodes requires group nodes");
                }
            }
            std::unordered_map<std::string, std::string> promotedParents;
            for (const auto& selId : selected) {
                std::string cur = selId;
                while (!cur.empty() && selected.contains(cur)) {
                    cur = parentIdOf(nodes[indexById[cur]]);
                }
                promotedParents[selId] = cur;
            }
            Ordered nextNodes = Ordered::array();
            for (const auto& existing : nodes) {
                const std::string eid = getStringOr(existing, "id");
                if (selected.contains(eid)) {
                    continue;
                }
                const std::string oldParent = parentIdOf(existing);
                if (!oldParent.empty() && selected.contains(oldParent)) {
                    if (!editableGeometry(existing)) {
                        return makeOpError("invalid_op", "Unsupported node geometry");
                    }
                    Ordered promoted = existing;
                    const std::string newParent = promotedParents[oldParent];
                    if (newParent.empty()) {
                        promoted.erase("parent_id");
                    } else {
                        promoted["parent_id"] = newParent;
                    }
                    const Point childAbs = absPos.at(eid);
                    const Point parentAbs = newParent.empty() ? Point{} : absPos.at(newParent);
                    const double relX = childAbs.x - parentAbs.x;
                    const double relY = childAbs.y - parentAbs.y;
                    if (!std::isfinite(relX) || !std::isfinite(relY)) {
                        return makeOpError("invalid_op", "Computed relative node position is not finite");
                    }
                    setPosition(promoted, Point{relX, relY});
                    nextNodes.push_back(std::move(promoted));
                } else {
                    nextNodes.push_back(existing);
                }
            }
            nodes = std::move(nextNodes);

            Ordered keptEdges = Ordered::array();
            for (const auto& e : edges) {
                if (!selected.contains(getStringOr(e, "source")) && !selected.contains(getStringOr(e, "target"))) {
                    keptEdges.push_back(e);
                }
            }
            edges = std::move(keptEdges);

            Ordered keptLinks = Ordered::array();
            for (const auto& l : links) {
                if (!selected.contains(getStringOr(l, "source")) && !selected.contains(getStringOr(l, "target"))) {
                    keptLinks.push_back(l);
                }
            }
            links = std::move(keptLinks);
        }
    }

    // ── Dynamic input/output port ops ───────────────────────────────────────
    else if (op == "addDynamicInput" || op == "renameDynamicInput" || op == "removeDynamicInput" ||
             op == "addDynamicOutput" || op == "renameDynamicOutput" || op == "removeDynamicOutput") {
        const std::string rawId = getStringOr(opObj, "id");
        const ResolveIdResult r = resolveEntityById(nodes, rawId, "node");
        if (r.index < 0) {
            return makeOpError(r.error.code, r.error.message);
        }
        const std::string& id = r.canonicalId;
        Ordered& node = nodes[static_cast<std::size_t>(r.index)];
        const std::string nodeType = getStringOr(node, "type");
        const Ordered* contract = findContract(contracts, nodeType);
        if (contract == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for node type: " + nodeType);
        }
        const bool isOutput = op.ends_with("Output");
        const bool isAdd = op.starts_with("add");
        const bool isRename = op.starts_with("rename");

        if (isOutput ? !contractSupportsDynamicOutputs(*contract) : !contractSupportsDynamicInputs(*contract)) {
            return makeOpError("dynamic_ports_unsupported", "Node metadata does not support editing these dynamic ports");
        }
        const std::string name = getStringOr(opObj, "name");
        const std::string newName = isRename ? getStringOr(opObj, "newName") : name;
        if (!isValidPortName(name) || !isValidPortName(newName)) {
            return makeOpError("invalid_port_name", "Invalid or reserved port name");
        }

        if (node.contains("dynamic_inputs") && !node["dynamic_inputs"].is_object()) {
            return makeOpError("invalid_op", "Unsupported dynamic_inputs container");
        }
        if (node.contains("dynamic_outputs") && !node["dynamic_outputs"].is_object()) {
            return makeOpError("invalid_op", "Unsupported dynamic_outputs container");
        }
        if (node.contains("dynamic_properties") && !node["dynamic_properties"].is_object()) {
            return makeOpError("invalid_op", "Unsupported dynamic_properties container");
        }

        Ordered dynInputs = node.contains("dynamic_inputs") ? node["dynamic_inputs"] : Ordered::object();
        Ordered dynOutputs = node.contains("dynamic_outputs") ? node["dynamic_outputs"] : Ordered::object();
        Ordered dynProps = node.contains("dynamic_properties") ? node["dynamic_properties"] : Ordered::object();

        const auto exists = [&](const std::string& candidate) {
            return isOutput ? dynOutputs.contains(candidate)
                            : (dynInputs.contains(candidate) || dynProps.contains(candidate));
        };
        const auto staticTaken = [&](const std::string& candidate) {
            return isOutput ? contractStaticOutputTaken(*contract, candidate)
                            : contractStaticInputTaken(*contract, candidate);
        };

        if (!isAdd && (!exists(name) || staticTaken(name))) {
            return makeOpError("not_found", "Unknown dynamic port: " + name);
        }
        if ((isAdd || (isRename && name != newName)) && (exists(newName) || staticTaken(newName))) {
            return makeOpError("port_name_collision", "Port name already exists: " + newName);
        }

        if (isAdd) {
            const bool hasType = opObj.contains("type") && !opObj["type"].is_null();
            if ((isOutput || hasType) && (!hasType || !validRawTypeJson(opObj["type"]))) {
                return makeOpError("invalid_op", "Invalid dynamic port type metadata");
            }
            if (!isOutput && hasType && !contractAllowsDynamicSlotType(*contract, opObj["type"])) {
                return makeOpError("disallowed_slot_type", "Dynamic input type is not allowed by node metadata");
            }
            if (isOutput) {
                dynOutputs[name] = opObj["type"];
            } else {
                Ordered val = std::string{};
                if (hasType) {
                    Ordered slot = Ordered::object();
                    slot["type"] = opObj["type"];
                    dynInputs[name] = std::move(slot);
                    val = seedValueForType(opObj["type"]);
                }
                if (opObj.contains("value")) {
                    val = opObj["value"];
                    if (hasType && !valueMatchesType(opObj["type"], val)) {
                        return makeOpError("invalid_value", "Dynamic input value does not match declared type");
                    }
                }
                dynProps[name] = std::move(val);
            }
        } else if (isRename) {
            if (name == newName) {
                result.changed = false;
                return result;
            }
            if (isOutput) {
                Ordered moved = dynOutputs[name];
                dynOutputs.erase(name);
                dynOutputs[newName] = std::move(moved);
            } else {
                if (dynInputs.contains(name)) {
                    Ordered moved = dynInputs[name];
                    dynInputs.erase(name);
                    dynInputs[newName] = std::move(moved);
                }
                if (dynProps.contains(name)) {
                    Ordered moved = dynProps[name];
                    dynProps.erase(name);
                    dynProps[newName] = std::move(moved);
                }
            }
        } else {
            if (isOutput) {
                dynOutputs.erase(name);
            } else {
                dynInputs.erase(name);
                dynProps.erase(name);
            }
        }

        if (isOutput) {
            node["dynamic_outputs"] = std::move(dynOutputs);
            if (!isAdd && node.contains("dynamic_output_correlation") && node["dynamic_output_correlation"].is_object()) {
                Ordered& corr = node["dynamic_output_correlation"];
                if (corr.contains(name)) {
                    Ordered entry = corr[name];
                    corr.erase(name);
                    if (isRename) {
                        corr[newName] = std::move(entry);
                    }
                }
            }
        } else {
            node["dynamic_inputs"] = std::move(dynInputs);
            node["dynamic_properties"] = std::move(dynProps);
        }

        if (!isAdd) {
            Ordered nextEdges = Ordered::array();
            for (const auto& edge : edges) {
                const bool match = isOutput
                                       ? (getStringOr(edge, "source") == id && getStringOr(edge, "sourceHandle") == name)
                                       : (getStringOr(edge, "target") == id && getStringOr(edge, "targetHandle") == name);
                if (match) {
                    if (isRename) {
                        Ordered renamed = edge;
                        renamed[isOutput ? "sourceHandle" : "targetHandle"] = newName;
                        nextEdges.push_back(std::move(renamed));
                    }
                } else {
                    nextEdges.push_back(edge);
                }
            }
            edges = std::move(nextEdges);
        }
    }

    // ── setDynamicInputType ─────────────────────────────────────────────────
    else if (op == "setDynamicInputType") {
        const std::string rawId = getStringOr(opObj, "id");
        const ResolveIdResult r = resolveEntityById(nodes, rawId, "node");
        if (r.index < 0) {
            return makeOpError(r.error.code, r.error.message);
        }
        const std::string& id = r.canonicalId;
        Ordered& node = nodes[static_cast<std::size_t>(r.index)];
        const std::string nodeType = getStringOr(node, "type");
        const Ordered* contract = findContract(contracts, nodeType);
        if (contract == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for node type: " + nodeType);
        }
        if (!contractSupportsDynamicInputs(*contract)) {
            return makeOpError("dynamic_ports_unsupported", "Node metadata does not support dynamic inputs");
        }
        if (isSchemaManagedInputNode(node)) {
            return makeOpError("schema_managed_inputs", "This node's schema sets its input types");
        }
        const std::string name = getStringOr(opObj, "name");
        Ordered dynInputs = (node.contains("dynamic_inputs") && node["dynamic_inputs"].is_object())
                                ? node["dynamic_inputs"]
                                : Ordered::object();
        Ordered dynProps = (node.contains("dynamic_properties") && node["dynamic_properties"].is_object())
                               ? node["dynamic_properties"]
                               : Ordered::object();
        if (name.empty() || (!dynInputs.contains(name) && !dynProps.contains(name)) ||
            contractStaticInputTaken(*contract, name)) {
            return makeOpError("not_found", "Unknown dynamic port: " + name);
        }
        for (const auto& e : edges) {
            if (getStringOr(e, "target") == id && getStringOr(e, "targetHandle") == name) {
                return makeOpError("port_connected", "Disconnect the input before changing its type");
            }
        }
        if (!opObj.contains("type") || !validRawTypeJson(opObj["type"])) {
            return makeOpError("invalid_op", "Invalid dynamic port type metadata");
        }
        if (!contractAllowsDynamicSlotType(*contract, opObj["type"])) {
            return makeOpError("disallowed_slot_type", "Dynamic input type is not allowed by node metadata");
        }
        Ordered slot = (dynInputs.contains(name) && dynInputs[name].is_object())
                           ? dynInputs[name]
                           : Ordered::object();
        slot["type"] = opObj["type"];
        dynInputs[name] = std::move(slot);

        const bool keepExisting = dynProps.contains(name) && valueMatchesType(opObj["type"], dynProps[name]);
        if (!keepExisting) {
            dynProps[name] = seedValueForType(opObj["type"]);
        }
        node["dynamic_inputs"] = std::move(dynInputs);
        node["dynamic_properties"] = std::move(dynProps);
    }

    // ── setChildGraph / setChildSnapshot ────────────────────────────────────
    else if (op == "setChildGraph" || op == "setChildSnapshot") {
        const std::string rawId = getStringOr(opObj, "id");
        const ResolveIdResult r = resolveEntityById(nodes, rawId, "node");
        if (r.index < 0) {
            return makeOpError(r.error.code, r.error.message);
        }
        Ordered& node = nodes[static_cast<std::size_t>(r.index)];
        const std::string nodeType = getStringOr(node, "type");
        if (findContract(contracts, nodeType) == nullptr) {
            return makeOpError("missing_node_type_contract", "Missing NodeTypeContract for node type: " + nodeType);
        }
        const std::string key = childGraphKey(node);
        if (key.empty()) {
            return makeOpError("invalid_op", "Node does not support child graphs: " + nodeType);
        }
        if (op == "setChildGraph" && (!opObj.contains("graph") || !opObj["graph"].is_object())) {
            return makeOpError("invalid_op", "setChildGraph requires object field 'graph'");
        }
        if (op == "setChildSnapshot" && (!opObj.contains("snapshot") || !opObj["snapshot"].is_object())) {
            return makeOpError("invalid_op", "setChildSnapshot requires object field 'snapshot'");
        }

        const Ordered previous = withChildPorts(node, contracts);
        Ordered* dataContainer = getEffectiveDataContainerMutable(node, true);
        if (dataContainer == nullptr) {
            return makeOpError("invalid_op", "Unsupported node data container");
        }
        if (op == "setChildSnapshot") {
            Ordered snap = opObj["snapshot"];
            if (opObj.contains("graph") && opObj["graph"].is_object() && key != "graph") {
                snap["graph"] = opObj["graph"];
            }
            (*dataContainer)[key] = std::move(snap);
        } else if (key == "graph") {
            (*dataContainer)[key] = opObj["graph"];
        } else {
            if (!dataContainer->contains(key) || !(*dataContainer)[key].is_object()) {
                (*dataContainer)[key] = Ordered::object();
            }
            (*dataContainer)[key]["graph"] = opObj["graph"];
        }
        node = withChildPorts(node, contracts);
        removeStaleChildEdges(previous, node, edges);
    }

    // ── patchChatData ───────────────────────────────────────────────────────
    else if (op == "patchChatData") {
        const std::string rawId = getStringOr(opObj, "id");
        const ResolveIdResult r = resolveEntityById(nodes, rawId, "node");
        if (r.index < 0) {
            return makeOpError(r.error.code, r.error.message);
        }
        if (!opObj.contains("data") || !opObj["data"].is_object()) {
            return makeOpError("invalid_op", "patchChatData requires object field 'data'");
        }
        Ordered& node = nodes[static_cast<std::size_t>(r.index)];
        const Ordered prevDynOutputs =
            (node.contains("dynamic_outputs") && node["dynamic_outputs"].is_object())
                ? node["dynamic_outputs"]
                : Ordered::object();
        const Ordered& patch = opObj["data"];
        if (getEffectiveDataContainerMutable(node, true) == nullptr) {
            return makeOpError("invalid_op", "Unsupported node data container");
        }
        if (!node.contains("ui_properties") || !node["ui_properties"].is_object()) {
            node["ui_properties"] = Ordered::object();
        }
        Ordered overlay = (node.contains("chat_data") && node["chat_data"].is_object())
                              ? node["chat_data"]
                              : Ordered::object();
        bool overlayModified = false;
        bool explicitDynOutputs = false;
        bool codeModified = false;

        const auto isUiField = [](std::string_view k) {
            return k == "title" || k == "color" || k == "collapsed" || k == "bypassed" ||
                   k == "model_id" || k == "endpoint_id" || k == "selected_generation" ||
                   k == "selected_generations" || k == "setupStepId" || k == "selectable";
        };

        for (const auto& [k, v] : patch.items()) {
            if (k == "properties") {
                if (!v.is_object()) {
                    return makeOpError("invalid_op", "patchChatData data.properties must be an object");
                }
                // Re-resolve after any mutation to `node` because ordered_json may reallocate its map vector.
                Ordered* propContainer = getEffectiveDataContainerMutable(node, true);
                if (propContainer == nullptr) {
                    return makeOpError("invalid_op", "Unsupported node data container");
                }
                for (const auto& [pk, pv] : v.items()) {
                    (*propContainer)[pk] = pv;
                    if (pk == "code") {
                        codeModified = true;
                    }
                }
            } else if (k == "dynamic_properties" || k == "dynamic_inputs" || k == "dynamic_outputs") {
                if (!v.is_object()) {
                    return makeOpError("invalid_op", "Port declarations must be objects");
                }
                node[k] = v;
                if (k == "dynamic_outputs") {
                    explicitDynOutputs = true;
                }
            } else if (isUiField(k)) {
                const std::string uiKey = (k == "setupStepId") ? "setup_step_id" : k;
                node["ui_properties"][uiKey] = v;
            } else {
                overlay[k] = v;
                overlayModified = true;
            }
        }
        if (overlayModified || !overlay.empty()) {
            node["chat_data"] = std::move(overlay);
        }
        if (explicitDynOutputs) {
            // Always preserve connected outgoing handles even when explicit dynamic_outputs omits them (ASTRA-DOC-CPP-97).
            preserveConnectedDynamicOutputs(node, edges, prevDynOutputs);
        }
        if (getStringOr(node, "type") == kCodeType) {
            const bool shouldReplace = codeModified || (!explicitDynOutputs && !nodeCodeSource(node).empty());
            applyCodePortInference(node, edges, shouldReplace);
        }
    }

    else {
        return makeOpError("unknown_op", "Unsupported workflow op: " + op);
    }

    if (keepLinks || !links.empty()) {
        graph["links"] = std::move(links);
    }
    if (auto err = validateGraph(graph)) {
        return makeOpError(err->code, err->message);
    }
    return result;
}

} // namespace

// ── WorkflowDocumentCore public API ─────────────────────────────────────────

WorkflowDocumentCore::WorkflowDocumentCore()
    : doc_(makeDefaultDocument()), revision_(0) {}

Ordered WorkflowDocumentCore::makeDefaultDocument() {
    Ordered doc = Ordered::object();
    Ordered graph = Ordered::object();
    graph["nodes"] = Ordered::array();
    graph["edges"] = Ordered::array();
    doc["graph"] = std::move(graph);
    return doc;
}

WorkflowOpOutcome WorkflowDocumentCore::init(
    std::string_view initialJson,
    bool includeDocument,
    const std::function<void(const WorkflowOpOutcome&)>& beforeCommit) {
    Ordered stagedDoc;
    std::int64_t nextRevision = 0;

    if (initialJson.empty()) {
        stagedDoc = makeDefaultDocument();
        nextRevision = 0;
    } else {
        Ordered parsed;
        std::string parseErr;
        if (!savejson::parseStrict(initialJson, parsed, parseErr, savejson::kMaxJsonDepth)) {
            return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
        }
        if (!parsed.is_object()) {
            return makeOutcomeError("invalid_document", "Initial workflow document must be a JSON object", revision_);
        }
        if (!parsed.contains("graph")) {
            Ordered graph = Ordered::object();
            graph["nodes"] = Ordered::array();
            graph["edges"] = Ordered::array();
            parsed["graph"] = std::move(graph);
        } else if (auto err = validateGraph(parsed["graph"])) {
            return makeOutcomeError(err->code, err->message, revision_);
        }
        if (parsed.contains("revision") && !parsed["revision"].is_null()) {
            const Ordered& revVal = parsed["revision"];
            if (revVal.is_number_unsigned()) {
                const std::uint64_t u = revVal.get<std::uint64_t>();
                if (u > static_cast<std::uint64_t>(kMaxAcceptedRevision)) {
                    return makeOutcomeError(
                        "invalid_revision",
                        "Workflow revision must be <= INT64_MAX - 1 to prevent overflow",
                        revision_);
                }
                nextRevision = static_cast<std::int64_t>(u);
            } else if (revVal.is_number_integer()) {
                nextRevision = revVal.get<std::int64_t>();
                if (nextRevision < 0 || nextRevision > kMaxAcceptedRevision) {
                    return makeOutcomeError(
                        "invalid_revision",
                        "Workflow revision must be a non-negative integer <= INT64_MAX - 1",
                        revision_);
                }
            } else {
                return makeOutcomeError(
                    "invalid_revision",
                    "Workflow revision must be a non-negative integer",
                    revision_);
            }
        }
        stagedDoc = std::move(parsed);
    }

    // Prepare outcome completely against staged state BEFORE committing (ASTRA-DOC-CPP-6).
    WorkflowOpOutcome out;
    out.ok = true;
    out.changed = false;
    out.revision = nextRevision;
    out.document = includeDocument ? stagedDoc : Ordered::object();
    out.delta = Ordered::object();
    out.inverseDelta = Ordered::object();
    out.idMap = Ordered::object();

    if (beforeCommit) {
        beforeCommit(out);
    }

    // Non-throwing commit.
    doc_.swap(stagedDoc);
    revision_ = nextRevision;
    return out;
}

WorkflowOpOutcome WorkflowDocumentCore::applyOp(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::string_view contractsJson,
    bool includeDocument,
    const std::function<void(const WorkflowOpOutcome&)>& beforeCommit) {
    if (opJson.empty()) {
        return makeOutcomeError("invalid_op", "Operation JSON must not be empty", revision_);
    }
    Ordered opObj;
    std::string parseErr;
    if (!savejson::parseStrict(opJson, opObj, parseErr, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }
    Ordered contracts = Ordered::object();
    if (!contractsJson.empty() &&
        !savejson::parseStrict(contractsJson, contracts, parseErr, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }
    if (!contracts.is_object()) {
        return makeOutcomeError("invalid_argument", "nodeTypeContracts must be a JSON object", revision_);
    }

    Ordered workingDoc = doc_;
    OpExecResult exec = applySingleOp(workingDoc, opObj, idSeed, batchOpIndex, contracts);
    if (!exec.ok) {
        return makeOutcomeError(std::move(exec.error.code), std::move(exec.error.message), revision_);
    }
    if (exec.changed && !savejson::checkDepth(workingDoc, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_op", "Resulting document exceeds maximum JSON nesting depth", revision_);
    }

    Ordered forwardDelta;
    Ordered inverseDelta;
    const bool deltaChanged = computeWorkflowDelta(doc_, workingDoc, forwardDelta, inverseDelta);
    const bool effectiveChanged = exec.changed && deltaChanged;

    std::int64_t nextRevision = revision_;
    if (effectiveChanged) {
        if (revision_ >= std::numeric_limits<std::int64_t>::max()) {
            return makeOutcomeError("revision_overflow", "Workflow revision overflow", revision_);
        }
        nextRevision = revision_ + 1;
        // Synchronize existing embedded revision on every changing transition (ASTRA-DOC-CPP-12).
        if (workingDoc.contains("revision")) {
            workingDoc["revision"] = nextRevision;
        }
    }

    // Prepare outcome against staged state BEFORE swapping into live doc_ (ASTRA-DOC-CPP-6, CPP-123).
    WorkflowOpOutcome out;
    out.ok = true;
    out.changed = effectiveChanged;
    out.revision = nextRevision;
    out.document = includeDocument ? (effectiveChanged ? workingDoc : doc_) : Ordered::object();
    out.delta = std::move(forwardDelta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(exec.idMap);

    if (beforeCommit) {
        beforeCommit(out);
    }

    // Non-throwing commit.
    if (effectiveChanged) {
        doc_.swap(workingDoc);
        revision_ = nextRevision;
    }
    return out;
}

WorkflowOpOutcome WorkflowDocumentCore::applyBatch(
    std::string_view opsJson,
    std::string_view idSeed,
    std::string_view contractsJson,
    bool includeDocument,
    const std::function<void(const WorkflowOpOutcome&)>& beforeCommit) {
    if (opsJson.empty()) {
        return makeOutcomeError("invalid_op", "Batch ops JSON must not be empty", revision_);
    }
    Ordered opsArr;
    std::string parseErr;
    if (!savejson::parseStrict(opsJson, opsArr, parseErr, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }
    if (!opsArr.is_array() || opsArr.empty() || opsArr.size() > kMaxWorkflowBatchOps) {
        return makeOutcomeError("invalid_op", "applyBatch requires between 1 and 64 operations", revision_);
    }
    Ordered contracts = Ordered::object();
    if (!contractsJson.empty() &&
        !savejson::parseStrict(contractsJson, contracts, parseErr, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }
    if (!contracts.is_object()) {
        return makeOutcomeError("invalid_argument", "nodeTypeContracts must be a JSON object", revision_);
    }

    Ordered workingDoc = doc_;
    Ordered mergedIdMap = Ordered::object();
    bool anyOpChanged = false;

    for (std::size_t i = 0; i < opsArr.size(); ++i) {
        OpExecResult exec = applySingleOp(workingDoc, opsArr[i], idSeed, static_cast<std::uint64_t>(i), contracts);
        if (!exec.ok) {
            return makeOutcomeError(std::move(exec.error.code), std::move(exec.error.message), revision_, i);
        }
        if (exec.changed) {
            anyOpChanged = true;
        }
        // Preserve operation-qualified mappings so earlier ops' IDs are never overwritten (ASTRA-DOC-CPP-17).
        if (exec.idMap.is_object()) {
            const std::string prefix = std::to_string(i) + ".";
            for (const auto& [k, v] : exec.idMap.items()) {
                mergedIdMap[prefix + k] = v;
            }
        }
    }

    if (anyOpChanged && !savejson::checkDepth(workingDoc, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_op", "Resulting document exceeds maximum JSON nesting depth", revision_);
    }

    Ordered forwardDelta;
    Ordered inverseDelta;
    const bool deltaChanged = computeWorkflowDelta(doc_, workingDoc, forwardDelta, inverseDelta);
    const bool effectiveChanged = anyOpChanged && deltaChanged;

    std::int64_t nextRevision = revision_;
    if (effectiveChanged) {
        if (revision_ >= std::numeric_limits<std::int64_t>::max()) {
            return makeOutcomeError("revision_overflow", "Workflow revision overflow", revision_);
        }
        nextRevision = revision_ + 1;
        if (workingDoc.contains("revision")) {
            workingDoc["revision"] = nextRevision;
        }
    }

    WorkflowOpOutcome out;
    out.ok = true;
    out.changed = effectiveChanged;
    out.revision = nextRevision;
    out.document = includeDocument ? (effectiveChanged ? workingDoc : doc_) : Ordered::object();
    out.delta = std::move(forwardDelta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(mergedIdMap);

    if (beforeCommit) {
        beforeCommit(out);
    }

    if (effectiveChanged) {
        doc_.swap(workingDoc);
        revision_ = nextRevision;
    }
    return out;
}

WorkflowApplyDeltaOutcome WorkflowDocumentCore::applyDelta(
    std::string_view deltaJson,
    bool includeDocument,
    const std::function<void(const WorkflowApplyDeltaOutcome&)>& beforeCommit) {
    WorkflowApplyDeltaOutcome out;
    if (deltaJson.empty()) {
        out.ok = false;
        out.errorCode = "invalid_delta";
        out.errorMessage = "Delta JSON must not be empty";
        out.revision = revision_;
        return out;
    }
    Ordered delta;
    std::string parseErr;
    if (!savejson::parseStrict(deltaJson, delta, parseErr, savejson::kMaxJsonDepth)) {
        out.ok = false;
        out.errorCode = "invalid_json";
        out.errorMessage = std::move(parseErr);
        out.revision = revision_;
        return out;
    }
    if (!delta.is_object() || getStringOr(delta, "kind") != "workflow") {
        out.ok = false;
        out.errorCode = "invalid_delta";
        out.errorMessage = "Delta must be a workflow delta object with kind='workflow'";
        out.revision = revision_;
        return out;
    }

    Ordered workingDoc = doc_;
    if (!workingDoc.contains("graph") || !workingDoc["graph"].is_object()) {
        workingDoc["graph"] = Ordered::object();
    }

    const auto applyArrayPatch = [](Ordered& arr, const Ordered& patch, bool orderParentsFirst, std::string& errOut) -> bool {
        if (!patch.is_object()) {
            errOut = "Array delta patch must be an object";
            return false;
        }
        // Full ordered replacement for ID-less / duplicate-ID collections (ASTRA-DOC-CPP-14).
        if (patch.contains("replace")) {
            if (!patch["replace"].is_array()) {
                errOut = "Array delta 'replace' must be an array";
                return false;
            }
            arr = patch["replace"];
            return true;
        }
        std::unordered_set<std::string> removed;
        if (patch.contains("removed")) {
            if (!patch["removed"].is_array()) {
                errOut = "Array delta 'removed' must be an array";
                return false;
            }
            for (const auto& r : patch["removed"]) {
                if (r.is_string()) {
                    removed.insert(r.get<std::string>());
                }
            }
        }
        if (!removed.empty()) {
            Ordered kept = Ordered::array();
            for (const auto& item : arr) {
                if (!removed.contains(getStringOr(item, "id"))) {
                    kept.push_back(item);
                }
            }
            arr = std::move(kept);
        }
        if (patch.contains("upserted")) {
            if (!patch["upserted"].is_array()) {
                errOut = "Array delta 'upserted' must be an array";
                return false;
            }
            std::vector<Ordered> newlyAdded;
            for (const auto& item : patch["upserted"]) {
                const std::string id = getStringOr(item, "id");
                bool updated = false;
                for (auto& existing : arr) {
                    if (getStringOr(existing, "id") == id) {
                        existing = item;
                        updated = true;
                        break;
                    }
                }
                if (!updated) {
                    newlyAdded.push_back(item);
                }
            }
            if (!newlyAdded.empty()) {
                if (!orderParentsFirst) {
                    for (auto& item : newlyAdded) {
                        arr.push_back(std::move(item));
                    }
                } else {
                    for (auto& item : newlyAdded) {
                        const std::string newId = getStringOr(item, "id");
                        std::size_t insertPos = arr.size();
                        for (std::size_t i = 0; i < arr.size(); ++i) {
                            if (parentIdOf(arr[i]) == newId) {
                                insertPos = i;
                                break;
                            }
                        }
                        if (insertPos == arr.size()) {
                            arr.push_back(std::move(item));
                        } else {
                            Ordered rebuilt = Ordered::array();
                            for (std::size_t i = 0; i < arr.size(); ++i) {
                                if (i == insertPos) {
                                    rebuilt.push_back(std::move(item));
                                }
                                rebuilt.push_back(arr[i]);
                            }
                            arr = std::move(rebuilt);
                        }
                    }
                }
            }
        }
        // Reconstruct explicit row order when encoded in the delta (ASTRA-DOC-CPP-15).
        if (patch.contains("order")) {
            if (!patch["order"].is_array()) {
                errOut = "Array delta 'order' must be an array";
                return false;
            }
            const Ordered& orderArr = patch["order"];
            if (orderArr.size() != arr.size()) {
                errOut = "Array delta 'order' length does not match resulting rows";
                return false;
            }
            std::unordered_map<std::string, std::size_t> indexById;
            indexById.reserve(arr.size());
            for (std::size_t i = 0; i < arr.size(); ++i) {
                const std::string id = getStringOr(arr[i], "id");
                if (id.empty() || !indexById.emplace(id, i).second) {
                    errOut = "Array delta 'order' requires unique non-empty row IDs";
                    return false;
                }
            }
            Ordered reordered = Ordered::array();
            std::unordered_set<std::string> seen;
            seen.reserve(orderArr.size());
            for (const auto& idVal : orderArr) {
                if (!idVal.is_string()) {
                    errOut = "Array delta 'order' entries must be strings";
                    return false;
                }
                const std::string& id = idVal.get_ref<const std::string&>();
                const auto it = indexById.find(id);
                if (it == indexById.end() || !seen.insert(id).second) {
                    errOut = "Array delta 'order' is not a valid permutation of resulting rows";
                    return false;
                }
                reordered.push_back(arr[it->second]);
            }
            arr = std::move(reordered);
        }
        return true;
    };

    {
        Ordered& graph = workingDoc["graph"];
        if (!graph.contains("nodes") || !graph["nodes"].is_array()) {
            graph["nodes"] = Ordered::array();
        }
        if (!graph.contains("edges") || !graph["edges"].is_array()) {
            graph["edges"] = Ordered::array();
        }
        std::string patchErr;
        if (delta.contains("nodes") && !applyArrayPatch(graph["nodes"], delta["nodes"], true, patchErr)) {
            out.ok = false;
            out.errorCode = "invalid_delta";
            out.errorMessage = std::move(patchErr);
            out.revision = revision_;
            return out;
        }
        if (delta.contains("edges") && !applyArrayPatch(graph["edges"], delta["edges"], false, patchErr)) {
            out.ok = false;
            out.errorCode = "invalid_delta";
            out.errorMessage = std::move(patchErr);
            out.revision = revision_;
            return out;
        }
        if (delta.contains("links")) {
            if (!delta["links"].is_object()) {
                out.ok = false;
                out.errorCode = "invalid_delta";
                out.errorMessage = "Links delta patch must be an object";
                out.revision = revision_;
                return out;
            }
            const Ordered& linksPatch = delta["links"];
            const bool hasExplicitPresent = linksPatch.contains("present") && linksPatch["present"].is_boolean();
            const bool shouldBePresent = hasExplicitPresent ? linksPatch["present"].get<bool>() : false;
            const bool hasReplaceNonEmpty = linksPatch.contains("replace") && linksPatch["replace"].is_array() && !linksPatch["replace"].empty();
            const bool hasAddingLinksChanges =
                hasReplaceNonEmpty ||
                (linksPatch.contains("upserted") && linksPatch["upserted"].is_array() && !linksPatch["upserted"].empty()) ||
                (linksPatch.contains("order") && linksPatch["order"].is_array() && !linksPatch["order"].empty());
            const bool hasLinksChanges =
                hasAddingLinksChanges ||
                (linksPatch.contains("removed") && linksPatch["removed"].is_array() && !linksPatch["removed"].empty());

            if (hasExplicitPresent && !shouldBePresent) {
                if (hasAddingLinksChanges) {
                    out.ok = false;
                    out.errorCode = "invalid_delta";
                    out.errorMessage = "Links delta cannot set present=false with non-empty upserts/order/replace";
                    out.revision = revision_;
                    return out;
                }
                graph.erase("links");
            } else if (shouldBePresent || hasLinksChanges) {
                if (!graph.contains("links") || !graph["links"].is_array()) {
                    graph["links"] = Ordered::array();
                }
                if (!applyArrayPatch(graph["links"], linksPatch, false, patchErr)) {
                    out.ok = false;
                    out.errorCode = "invalid_delta";
                    out.errorMessage = std::move(patchErr);
                    out.revision = revision_;
                    return out;
                }
            }
        }
    }
    if (delta.contains("meta")) {
        if (!delta["meta"].is_object()) {
            out.ok = false;
            out.errorCode = "invalid_delta";
            out.errorMessage = "Meta delta must be an object";
            out.revision = revision_;
            return out;
        }
        const Ordered& meta = delta["meta"];
        // Enforce shared metadata allowlist and validators in both unset and set (ASTRA-DOC-CPP-16).
        if (meta.contains("unset")) {
            if (!meta["unset"].is_array()) {
                out.ok = false;
                out.errorCode = "invalid_delta";
                out.errorMessage = "Meta delta 'unset' must be an array";
                out.revision = revision_;
                return out;
            }
            for (const auto& k : meta["unset"]) {
                if (!k.is_string()) {
                    out.ok = false;
                    out.errorCode = "invalid_delta";
                    out.errorMessage = "Meta delta 'unset' entries must be strings";
                    out.revision = revision_;
                    return out;
                }
                const std::string& field = k.get_ref<const std::string&>();
                if (!isAllowedWorkflowMetaField(field)) {
                    out.ok = false;
                    out.errorCode = "invalid_delta";
                    out.errorMessage = "Disallowed metadata field in unset: " + field;
                    out.revision = revision_;
                    return out;
                }
                workingDoc.erase(field);
            }
        }
        if (meta.contains("set")) {
            if (!meta["set"].is_object()) {
                out.ok = false;
                out.errorCode = "invalid_delta";
                out.errorMessage = "Meta delta 'set' must be an object";
                out.revision = revision_;
                return out;
            }
            for (const auto& [k, v] : meta["set"].items()) {
                if (!isAllowedWorkflowMetaField(k)) {
                    out.ok = false;
                    out.errorCode = "invalid_delta";
                    out.errorMessage = "Disallowed metadata field in set: " + k;
                    out.revision = revision_;
                    return out;
                }
                if (auto err = validateWorkflowMetaValue(k, v, "invalid_delta")) {
                    out.ok = false;
                    out.errorCode = err->code;
                    out.errorMessage = err->message;
                    out.revision = revision_;
                    return out;
                }
                workingDoc[k] = v;
            }
        }
    }

    if (auto err = validateGraph(workingDoc["graph"])) {
        out.ok = false;
        out.errorCode = err->code;
        out.errorMessage = err->message;
        out.revision = revision_;
        return out;
    }
    if (!savejson::checkDepth(workingDoc, savejson::kMaxJsonDepth)) {
        out.ok = false;
        out.errorCode = "invalid_delta";
        out.errorMessage = "Resulting document exceeds maximum JSON nesting depth";
        out.revision = revision_;
        return out;
    }

    Ordered forwardDelta;
    Ordered inverseDelta;
    const bool changed = computeWorkflowDelta(doc_, workingDoc, forwardDelta, inverseDelta);
    std::int64_t nextRevision = revision_;
    if (changed) {
        if (revision_ >= std::numeric_limits<std::int64_t>::max()) {
            out.ok = false;
            out.errorCode = "revision_overflow";
            out.errorMessage = "Workflow revision overflow";
            out.revision = revision_;
            return out;
        }
        nextRevision = revision_ + 1;
        if (workingDoc.contains("revision")) {
            workingDoc["revision"] = nextRevision;
        }
    }

    out.ok = true;
    out.changed = changed;
    out.revision = nextRevision;
    out.document = includeDocument ? (changed ? workingDoc : doc_) : Ordered::object();
    out.inverseDelta = std::move(inverseDelta);

    if (beforeCommit) {
        beforeCommit(out);
    }

    if (changed) {
        doc_.swap(workingDoc);
        revision_ = nextRevision;
    }
    return out;
}

std::string WorkflowDocumentCore::getSnapshot(int indent) const {
    return savejson::stringifyExact(doc_, indent);
}

} // namespace nodetool::document_cores::workflow
