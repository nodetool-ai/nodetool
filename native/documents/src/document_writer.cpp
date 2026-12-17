#include <nodetool/documents/document_writer.h>
#include <nodetool/documents/sketch_file.h>

#include <nodetool/protocol/generated/application_validators.h>
#include <nodetool/protocol/generated/jsscript_validators.h>
#include <nodetool/protocol/generated/scripts_validators.h>
#include <nodetool/protocol/generated/sketch_validators.h>
#include <nodetool/protocol/generated/storyboards_validators.h>
#include <nodetool/protocol/generated/timeline_validators.h>
#include <nodetool/protocol/generated/workflows_validators.h>
#include <nodetool/protocol/validation.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstddef>
#include <map>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace nodetool::documents {
namespace {

using Json = nlohmann::json;
using Ordered = nlohmann::ordered_json;

constexpr std::size_t kMaxFileStem = 100;
constexpr int kMaxFileSuffix = 100000;
constexpr std::size_t kMaxEventOpsBytes = std::size_t{256} * 1024U;

constexpr std::array<DocumentFileSpec, 7> kSpecs{{
    {DocumentKind::Script, "script", "scripts", "Scripts", ".script.json", "nodetool.script", "Untitled script",
     "Script not found", "script", "application/json", false, false, false},
    {DocumentKind::Storyboard, "storyboard", "storyboards", "Storyboards", ".storyboard.json", "nodetool.storyboard",
     "Untitled storyboard", "Storyboard not found", "storyboard", "application/json", true, false, false},
    {DocumentKind::JsScript, "jsscript", "js_scripts", "JsScripts", ".jsscript.json", "nodetool.jsscript",
     "Untitled script", "JS script not found", "jsscript", "application/json", false, false, false},
    {DocumentKind::Application, "application", "applications", "Apps", ".app.json", "nodetool.app", "Untitled app",
     "Application not found", "application", "application/json", false, false, false},
    {DocumentKind::Timeline, "timeline", "timeline_sequences", "Timelines", ".timeline.json", "nodetool.timeline",
     "Untitled timeline", "Timeline sequence not found", "timeline", "application/json", true, true, true},
    {DocumentKind::Workflow, "workflow", "nodetool_workflows", "Workflows", ".workflow.json", "nodetool.workflow",
     "Untitled workflow", "Workflow not found", "workflow", "application/json", false, true, true},
    {DocumentKind::ImageDocument, "image_document", "image_documents", "Sketches", ".sketch.ora", "nodetool.sketch",
     "Untitled sketch", "Image document not found", "sketch", "image/openraster", true, false, false},
}};

std::string lowerAscii(std::string_view text) {
    std::string out(text);
    std::transform(out.begin(), out.end(), out.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

std::pair<char32_t, std::size_t> codePoint(std::string_view text, std::size_t at) noexcept {
    const auto lead = static_cast<unsigned char>(text[at]);
    std::size_t length = lead >= 0xF0 ? 4 : lead >= 0xE0 ? 3 : lead >= 0xC0 ? 2 : 1;
    if (at + length > text.size()) length = 1;
    if (length == 1) return {lead, 1};
    char32_t value = lead & (0xFFU >> (length + 1));
    for (std::size_t i = 1; i < length; ++i) {
        value = (value << 6U) | (static_cast<unsigned char>(text[at + i]) & 0x3FU);
    }
    return {value, length};
}

bool jsSpace(char32_t c) noexcept {
    return c == ' ' || (c >= 0x09 && c <= 0x0D) || c == 0xA0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200A) ||
           c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000 || c == 0xFEFF;
}

bool refusedInName(char32_t c) noexcept {
    return c < 0x20 || c == 0x7F || c == '<' || c == '>' || c == ':' || c == '"' || c == '/' || c == '\\' ||
           c == '|' || c == '?' || c == '*';
}

bool windowsReserved(const std::string& stem) {
    const std::string name = lowerAscii(stem);
    if (name == "con" || name == "prn" || name == "aux" || name == "nul") return true;
    return name.size() == 4 && (name.starts_with("com") || name.starts_with("lpt")) &&
           std::isdigit(static_cast<unsigned char>(name[3])) != 0;
}

bool validDocumentId(std::string_view id) noexcept {
    if (id.empty() || id.size() > 128 || std::isalnum(static_cast<unsigned char>(id.front())) == 0) return false;
    return std::all_of(id.begin(), id.end(), [](unsigned char c) {
        return std::isalnum(c) != 0 || c == '_' || c == ':' || c == '.' || c == '-';
    });
}

bool safeRelativeKey(std::string_view key) noexcept {
    if (key.empty() || key.front() == '/' || key.find('\\') != std::string_view::npos ||
        key.find('\0') != std::string_view::npos) {
        return false;
    }
    std::size_t start = 0;
    while (start <= key.size()) {
        const std::size_t slash = std::min(key.find('/', start), key.size());
        const std::string_view part = key.substr(start, slash - start);
        if (part.empty() || part == "." || part == "..") return false;
        start = slash + 1;
    }
    return true;
}

const Ordered* findKey(const Ordered& obj, const std::string& key) {
    if (!obj.is_object()) return nullptr;
    const auto it = obj.find(key);
    return it == obj.end() ? nullptr : &*it;
}

bool sameJson(const Ordered* a, const Ordered* b) {
    if (a == nullptr && b == nullptr) return true;
    if (a == nullptr || b == nullptr) return false;
    return Json(*a) == Json(*b);
}

std::int64_t toInt64Number(const Ordered& value) {
    if (value.is_number_integer() || value.is_number_unsigned()) return value.get<std::int64_t>();
    const double d = value.get<double>();
    return static_cast<std::int64_t>(std::llround(d));
}

std::int64_t timelineDurationMsOf(const Ordered& document) {
    const Ordered* clips = findKey(document, "clips");
    if (clips == nullptr || !clips->is_array()) return 0;
    double end = 0.0;
    for (const auto& clip : *clips) {
        const auto numAt = [&](const char* key) {
            const Ordered* v = findKey(clip, key);
            const double n = (v != nullptr && v->is_number()) ? v->get<double>() : 0.0;
            return std::isfinite(n) ? n : 0.0;
        };
        end = std::max(end, numAt("startMs") + numAt("durationMs"));
    }
    return static_cast<std::int64_t>(std::llround(end));
}

bool isIdKeyedArrayKey(DocumentKind kind, std::string_view key) noexcept {
    switch (kind) {
    case DocumentKind::Script:
        return key == "cast" || key == "sections" || key == "lines" || key == "takes";
    case DocumentKind::Storyboard:
        return key == "shots" || key == "scenes" || key == "entities" || key == "cast" || key == "frames" ||
               key == "panels" || key == "beats" || key == "takes";
    case DocumentKind::Timeline:
        return key == "tracks" || key == "trackFolders" || key == "clips" || key == "markers" ||
               key == "storyboardMaterializations" || key == "mediaTracks" || key == "versions" || key == "keyframes";
    case DocumentKind::Workflow:
        return key == "nodes" || key == "edges";
    case DocumentKind::Application:
        return key == "operations" || key == "resources" || key == "variables" || key == "content" || key == "pages" ||
               key == "actions";
    case DocumentKind::JsScript:
        return key == "inputs" || key == "outputs" || key == "secrets" || key == "tests";
    case DocumentKind::ImageDocument:
        return key == "layers" || key == "layerBindings" || key == "effects";
    }
    return false;
}

struct IndexedArray {
    bool valid = false;
    std::vector<std::string> order;
    std::map<std::string, const Ordered*> byId;
};

IndexedArray indexById(const Ordered& arr) {
    IndexedArray out;
    if (!arr.is_array()) return out;
    out.order.reserve(arr.size());
    for (const auto& item : arr) {
        if (!item.is_object()) return out;
        const auto idIt = item.find("id");
        if (idIt == item.end() || !idIt->is_string()) return out;
        const std::string& id = idIt->get_ref<const std::string&>();
        if (id.empty() || out.byId.contains(id)) return out;
        out.order.push_back(id);
        out.byId.emplace(id, &item);
    }
    out.valid = true;
    return out;
}

Ordered mergeObjects(DocumentKind kind, const Ordered& base, const Ordered& disk, const Ordered& incoming,
                     const std::string& path, std::vector<std::string>& conflicts);

Ordered mergeIdArray(DocumentKind kind, const Ordered& baseArr, const Ordered& diskArr, const Ordered& incomingArr,
                     const std::string& path, std::vector<std::string>& conflicts) {
    const IndexedArray base = indexById(baseArr);
    const IndexedArray disk = indexById(diskArr);
    const IndexedArray incoming = indexById(incomingArr);
    if (!base.valid || !disk.valid || !incoming.valid) {
        conflicts.push_back(path);
        return Ordered::array();
    }

    std::vector<std::string> baseShared;
    std::vector<std::string> diskShared;
    std::vector<std::string> incomingShared;
    for (const auto& id : base.order) {
        if (disk.byId.contains(id) && incoming.byId.contains(id)) baseShared.push_back(id);
    }
    for (const auto& id : disk.order) {
        if (base.byId.contains(id) && incoming.byId.contains(id)) diskShared.push_back(id);
    }
    for (const auto& id : incoming.order) {
        if (base.byId.contains(id) && disk.byId.contains(id)) incomingShared.push_back(id);
    }
    const bool diskReordered = diskShared != baseShared;
    const bool incomingReordered = incomingShared != baseShared;
    if (diskReordered && incomingReordered && diskShared != incomingShared) {
        conflicts.push_back(path + ".order");
        return Ordered::array();
    }

    std::unordered_set<std::string> keptIds;
    std::map<std::string, Ordered> mergedItems;
    for (const auto& id : base.order) {
        const Ordered* b = base.byId.at(id);
        const auto dIt = disk.byId.find(id);
        const auto iIt = incoming.byId.find(id);
        const bool inDisk = dIt != disk.byId.end();
        const bool inIncoming = iIt != incoming.byId.end();
        if (!inDisk && !inIncoming) continue;
        if (!inDisk && inIncoming) {
            if (!sameJson(iIt->second, b)) conflicts.push_back(path + "[" + id + "]");
            continue;
        }
        if (inDisk && !inIncoming) {
            if (!sameJson(dIt->second, b)) conflicts.push_back(path + "[" + id + "]");
            continue;
        }
        keptIds.insert(id);
        const Ordered* d = dIt->second;
        const Ordered* i = iIt->second;
        if (sameJson(d, i) || sameJson(d, b)) {
            mergedItems.emplace(id, *i);
        } else if (sameJson(i, b)) {
            mergedItems.emplace(id, *d);
        } else {
            mergedItems.emplace(id, mergeObjects(kind, *b, *d, *i, path + "[" + id + "]", conflicts));
        }
    }

    for (const auto& id : incoming.order) {
        if (base.byId.contains(id)) continue;
        const auto dIt = disk.byId.find(id);
        if (dIt != disk.byId.end() && !sameJson(dIt->second, incoming.byId.at(id))) {
            conflicts.push_back(path + "[" + id + "]");
            continue;
        }
        keptIds.insert(id);
        mergedItems.emplace(id, *incoming.byId.at(id));
    }
    for (const auto& id : disk.order) {
        if (base.byId.contains(id) || incoming.byId.contains(id)) continue;
        keptIds.insert(id);
        mergedItems.emplace(id, *disk.byId.at(id));
    }

    const std::vector<std::string>& backbone = diskReordered ? diskShared : incomingShared;
    std::unordered_map<std::string, std::size_t> backboneIndex;
    backboneIndex.reserve(backbone.size());
    for (std::size_t idx = 0; idx < backbone.size(); ++idx) backboneIndex.emplace(backbone[idx], idx);

    auto collectSlots = [&](const std::vector<std::string>& order,
                            std::vector<std::vector<std::string>>& slots,
                            std::unordered_map<std::string, std::size_t>& slotOf) -> bool {
        slots.assign(backbone.size() + 1, {});
        bool hasPrev = false;
        std::size_t prevIdx = 0;
        std::vector<std::string> pending;
        const auto flushPending = [&](bool hasNext, std::size_t nextIdx) -> bool {
            if (pending.empty()) return true;
            const std::size_t targetSlot = hasNext ? nextIdx : backbone.size();
            if (!hasPrev) {
                if (hasNext && nextIdx != 0) return false;
            } else if (!hasNext) {
                if (prevIdx + 1 != backbone.size()) return false;
            } else {
                if (prevIdx + 1 != nextIdx) return false;
            }
            for (auto& id : pending) {
                slotOf.emplace(id, targetSlot);
                slots[targetSlot].push_back(std::move(id));
            }
            pending.clear();
            return true;
        };
        for (const auto& id : order) {
            const auto it = backboneIndex.find(id);
            if (it != backboneIndex.end()) {
                if (!flushPending(true, it->second)) return false;
                hasPrev = true;
                prevIdx = it->second;
            } else if (keptIds.contains(id)) {
                pending.push_back(id);
            }
        }
        return flushPending(false, backbone.size());
    };

    std::vector<std::vector<std::string>> diskSlots;
    std::vector<std::vector<std::string>> incomingSlots;
    std::unordered_map<std::string, std::size_t> diskSlotOf;
    std::unordered_map<std::string, std::size_t> incomingSlotOf;
    if (!collectSlots(disk.order, diskSlots, diskSlotOf) ||
        !collectSlots(incoming.order, incomingSlots, incomingSlotOf)) {
        conflicts.push_back(path + ".order");
        return Ordered::array();
    }
    for (const auto& [id, dSlot] : diskSlotOf) {
        const auto it = incomingSlotOf.find(id);
        if (it != incomingSlotOf.end() && it->second != dSlot) {
            conflicts.push_back(path + ".order");
            return Ordered::array();
        }
    }

    Ordered out = Ordered::array();
    std::unordered_set<std::string> emitted;
    const auto emitId = [&](const std::string& id) {
        if (keptIds.contains(id) && emitted.insert(id).second) out.push_back(std::move(mergedItems.at(id)));
    };
    const auto emitSlot = [&](std::size_t s) -> bool {
        const auto& d = diskSlots[s];
        const auto& i = incomingSlots[s];
        if (d.empty()) {
            for (const auto& id : i) emitId(id);
            return true;
        }
        if (i.empty() || d == i) {
            for (const auto& id : d) emitId(id);
            return true;
        }
        if (s != backbone.size()) return false;
        std::vector<std::string> dShared;
        std::vector<std::string> iShared;
        for (const auto& id : d) {
            if (incomingSlotOf.contains(id)) dShared.push_back(id);
        }
        for (const auto& id : i) {
            if (diskSlotOf.contains(id)) iShared.push_back(id);
        }
        if (dShared != iShared) return false;
        for (const auto& id : i) emitId(id);
        for (const auto& id : d) emitId(id);
        return true;
    };
    for (std::size_t idx = 0; idx < backbone.size(); ++idx) {
        if (!emitSlot(idx)) {
            conflicts.push_back(path + ".order");
            return Ordered::array();
        }
        emitId(backbone[idx]);
    }
    if (!emitSlot(backbone.size())) {
        conflicts.push_back(path + ".order");
        return Ordered::array();
    }
    return out;
}

Ordered mergeObjects(DocumentKind kind, const Ordered& base, const Ordered& disk, const Ordered& incoming,
                     const std::string& path, std::vector<std::string>& conflicts) {
    static const Ordered kEmptyObj = Ordered::object();
    static const Ordered kEmptyArr = Ordered::array();

    std::vector<std::string> keys;
    std::unordered_set<std::string> seen;
    const auto collectKeys = [&](const Ordered& obj) {
        if (!obj.is_object()) return;
        for (const auto& [k, _] : obj.items()) {
            if (seen.insert(k).second) keys.push_back(k);
        }
    };
    collectKeys(incoming);
    collectKeys(disk);
    collectKeys(base);

    Ordered out = Ordered::object();
    for (const auto& k : keys) {
        const Ordered* b = findKey(base, k);
        const Ordered* d = findKey(disk, k);
        const Ordered* i = findKey(incoming, k);
        if (sameJson(d, i) || sameJson(d, b)) {
            if (i != nullptr) out[k] = *i;
        } else if (sameJson(i, b)) {
            if (d != nullptr) out[k] = *d;
        } else {
            const std::string childPath = path.empty() ? k : (path + "." + k);
            if (d != nullptr && i != nullptr && d->is_object() && i->is_object() &&
                (b == nullptr || b->is_object())) {
                out[k] = mergeObjects(kind, b != nullptr ? *b : kEmptyObj, *d, *i, childPath, conflicts);
            } else if (isIdKeyedArrayKey(kind, k) && d != nullptr && i != nullptr && d->is_array() && i->is_array() &&
                       (b == nullptr || b->is_array())) {
                out[k] = mergeIdArray(kind, b != nullptr ? *b : kEmptyArr, *d, *i, childPath, conflicts);
            } else {
                conflicts.push_back(childPath);
            }
        }
    }
    return out;
}

std::string formatFirstIssue(const protocol::ValidationResult& res, std::string_view label,
                             std::string_view fallbackPath) {
    std::string details = std::string(label);
    if (!res.issues.empty()) {
        const auto& first = res.issues.front();
        const std::string issuePath = protocol::formatIssuePath(first.path);
        details += ": " + (issuePath.empty() ? std::string(fallbackPath) : issuePath) + " " + first.message;
    }
    return details;
}

Result<void> validateContentJson(DocumentKind kind, std::string_view docId, const Ordered& content) {
    if (!content.is_object()) {
        return Error{Errc::Conflict,
                     kind == DocumentKind::Workflow ? "\"graph\" must be a JSON object"
                                                    : "\"document\" must be a JSON object",
                     "file_changed"};
    }
    const Json j = Json(content);
    switch (kind) {
    case DocumentKind::Script: {
        const auto res = protocol::scripts::validate_scriptDocument(j);
        if (!res.success) {
            return Error{Errc::Conflict,
                         formatFirstIssue(res, "\"document\" on disk is not a valid script document", "document"),
                         "file_changed"};
        }
        return {};
    }
    case DocumentKind::Storyboard: {
        const auto res = protocol::storyboards::validate_storyboardDocument(j);
        if (!res.success) {
            return Error{Errc::Conflict,
                         formatFirstIssue(res, "\"document\" on disk is not a valid storyboard document", "document"),
                         "file_changed"};
        }
        return {};
    }
    case DocumentKind::JsScript: {
        const auto res = protocol::jsscript::validate_jsScriptDocument(j);
        if (!res.success) {
            return Error{Errc::Conflict,
                         formatFirstIssue(res, "\"document\" on disk is not a valid JS script document", "document"),
                         "file_changed"};
        }
        return {};
    }
    case DocumentKind::Application: {
        const auto res = protocol::application::validate_applicationDocument(j);
        if (!res.success) {
            return Error{Errc::Conflict,
                         formatFirstIssue(res, "\"document\" on disk is not a valid application document", "document"),
                         "file_changed"};
        }
        return {};
    }
    case DocumentKind::Timeline: {
        for (const char* list : {"tracks", "clips", "markers"}) {
            const Ordered* m = findKey(content, list);
            if (m == nullptr || !m->is_array()) {
                return Error{Errc::Conflict,
                             "\"document\" must contain \"tracks\", \"clips\" and \"markers\" lists",
                             "file_changed"};
            }
        }
        const auto res = protocol::timeline::validate_timelineDocument(j);
        if (!res.success) {
            return Error{Errc::Conflict,
                         formatFirstIssue(res, "\"document\" on disk is not a valid timeline document", "document"),
                         "file_changed"};
        }
        return {};
    }
    case DocumentKind::Workflow: {
        const Ordered* nodes = findKey(content, "nodes");
        const Ordered* edges = findKey(content, "edges");
        if (nodes == nullptr || !nodes->is_array() || edges == nullptr || !edges->is_array()) {
            return Error{Errc::Conflict, "\"graph\" must be an object with \"nodes\" and \"edges\" lists",
                         "file_changed"};
        }
        const auto res = protocol::workflows::validate_updateInput(
            Json{{"id", std::string(docId.empty() ? "wf" : docId)}, {"name", ""}, {"access", "private"}, {"graph", j}});
        for (const auto& issue : res.issues) {
            const auto* first = issue.path.empty() ? nullptr : std::get_if<std::string>(&issue.path.front());
            if (first != nullptr && *first == "graph") {
                const std::string issuePath = protocol::formatIssuePath(issue.path);
                return Error{Errc::Conflict,
                             "\"graph\" on disk is not a valid workflow graph: " + issuePath + " " + issue.message,
                             "file_changed"};
            }
        }
        return {};
    }
    case DocumentKind::ImageDocument: {
        const Ordered* sketch = findKey(content, "sketch");
        const Ordered* bindings = findKey(content, "layerBindings");
        if (sketch == nullptr || !sketch->is_object() || bindings == nullptr || !bindings->is_array()) {
            return Error{Errc::Conflict, "\"document\" must contain \"sketch\" and \"layerBindings\"", "file_changed"};
        }
        auto isExternalImagePath = [](std::string_view p) {
            return p.starts_with("data/") || p.starts_with("nodetool/history/");
        };
        auto checkMissingImage = [&](const Ordered& data) -> std::optional<std::string> {
            if (data.is_string() && isExternalImagePath(data.get_ref<const std::string&>())) {
                return data.get<std::string>();
            }
            if (data.is_object()) {
                if (const Ordered* env = findKey(data, "ntlayer"); env != nullptr && env->is_object()) {
                    if (const Ordered* img = findKey(*env, "image"); img != nullptr && img->is_string()) {
                        return img->get<std::string>();
                    }
                    return data.dump();
                }
            }
            return std::nullopt;
        };
        if (const Ordered* layers = findKey(*sketch, "layers"); layers != nullptr && layers->is_array()) {
            for (const auto& layer : *layers) {
                if (!layer.is_object()) continue;
                if (const Ordered* data = findKey(layer, "data"); data != nullptr) {
                    if (auto missing = checkMissingImage(*data)) {
                        return Error{Errc::Conflict, "The image of a layer is missing: " + *missing, "file_changed"};
                    }
                }
            }
        }
        const auto res = protocol::sketch::validate_imageDocumentData(j);
        if (!res.success) {
            return Error{Errc::Conflict,
                         formatFirstIssue(res, "\"document\" on disk is not a valid sketch document", "document"),
                         "file_changed"};
        }
        return {};
    }
    }
    return Error{Errc::Unsupported, "unknown document kind", "kind"};
}

template <class T>
std::optional<T> mergeOptionalScalar(const std::optional<T>& base, const std::optional<T>& disk,
                                     const std::optional<T>& incoming, const std::string& fieldName,
                                     std::vector<std::string>& conflicts) {
    if (!incoming.has_value()) {
        return disk.has_value() ? disk : base;
    }
    if (disk == incoming || disk == base) return incoming;
    if (incoming == base) return disk;
    conflicts.push_back(fieldName);
    return incoming;
}

Ordered mergeObjectBody(DocumentKind kind, const Ordered& baseOrd, const Ordered& diskOrd,
                        const std::optional<Ordered>& incomingOrd, const std::string& rootPath,
                        std::vector<std::string>& conflicts) {
    const Json baseJ = Json(baseOrd);
    const Json diskJ = Json(diskOrd);
    if (diskJ == baseJ) {
        return incomingOrd ? *incomingOrd : diskOrd;
    }
    if (!incomingOrd.has_value() || Json(*incomingOrd) == baseJ) {
        return diskOrd;
    }
    if (diskJ == Json(*incomingOrd)) {
        return *incomingOrd;
    }
    return mergeObjects(kind, baseOrd, diskOrd, *incomingOrd, rootPath, conflicts);
}

Ordered inOrderOf(const Json& value, const Ordered& preferred) {
    if (value.is_object() && preferred.is_object()) {
        Ordered out = Ordered::object();
        std::unordered_set<std::string> done;
        for (const auto& [k, prefVal] : preferred.items()) {
            const auto it = value.find(k);
            if (it != value.end()) {
                out[k] = inOrderOf(*it, prefVal);
                done.insert(k);
            }
        }
        for (const auto& [k, v] : value.items()) {
            if (!done.contains(k)) out[k] = Ordered(v);
        }
        return out;
    }
    if (value.is_array() && preferred.is_array()) {
        Ordered out = Ordered::array();
        for (std::size_t i = 0; i < value.size(); ++i) {
            if (i < preferred.size()) out.push_back(inOrderOf(value[i], preferred[i]));
            else out.push_back(Ordered(value[i]));
        }
        return out;
    }
    return Ordered(value);
}

} // namespace

const DocumentFileSpec* documentFileSpec(DocumentKind kind) noexcept {
    if (kind == DocumentKind::ImageDocument && !hasNativeSketchCodec()) return nullptr;
    for (const auto& spec : kSpecs) {
        if (spec.kind == kind) return &spec;
    }
    return nullptr;
}

std::string documentFileStem(std::string_view name, std::string_view untitled) {
    std::string cleaned;
    bool space = true;
    for (std::size_t at = 0; at < name.size();) {
        const auto [c, length] = codePoint(name, at);
        if (refusedInName(c) || jsSpace(c)) {
            if (!space) cleaned.push_back(' ');
            space = true;
        } else {
            cleaned.append(name.substr(at, length));
            space = false;
        }
        at += length;
    }
    while (!cleaned.empty() && cleaned.back() == ' ') cleaned.pop_back();
    const std::size_t firstNotDot = cleaned.find_first_not_of('.');
    if (firstNotDot == std::string::npos) cleaned.clear();
    else cleaned.erase(0, firstNotDot);

    std::string stem;
    std::size_t count = 0;
    for (std::size_t at = 0; at < cleaned.size() && count < kMaxFileStem; ++count) {
        const std::size_t length = codePoint(cleaned, at).second;
        stem.append(cleaned, at, length);
        at += length;
    }
    while (!stem.empty() && (stem.back() == '.' || stem.back() == ' ')) stem.pop_back();
    const std::size_t firstNotSpace = stem.find_first_not_of(' ');
    if (firstNotSpace == std::string::npos) stem.clear();
    else stem.erase(0, firstNotSpace);

    if (stem.empty()) return std::string(untitled);
    return windowsReserved(stem) ? stem + "-file" : stem;
}

Result<std::string> allocateDocumentFilePath(DocumentKind kind, std::string_view name,
                                             const std::set<std::string>& takenFileNamesLower,
                                             const std::set<std::string>& recordedPathsLower) {
    const DocumentFileSpec* spec = documentFileSpec(kind);
    if (spec == nullptr) {
        return Error{Errc::Unsupported, "document kind does not use JSON project files", "kind"};
    }
    const std::string stem = documentFileStem(name, spec->untitled);
    for (int n = 1; n <= kMaxFileSuffix; ++n) {
        const std::string fileName =
            (n == 1 ? stem : stem + "-" + std::to_string(n)) + std::string(spec->suffix);
        const std::string candidate = std::string(spec->directory) + "/" + fileName;
        if (!safeRelativeKey(candidate)) {
            return Error{Errc::Invalid, "the document file name " + candidate + " is not valid", "file_path"};
        }
        if (takenFileNamesLower.contains(lowerAscii(fileName))) continue;
        if (recordedPathsLower.contains(lowerAscii(candidate))) continue;
        return candidate;
    }
    return Error{Errc::Conflict,
                 "No free file name for \"" + stem + std::string(spec->suffix) + "\"",
                 "file_path"};
}

Result<std::string> formatDocumentProjectFile(DocumentKind kind, const ProjectFileData& data) {
    const DocumentFileSpec* spec = documentFileSpec(kind);
    if (spec == nullptr) {
        return Error{Errc::Unsupported, "document kind does not use JSON project files", "kind"};
    }
    Ordered file = Ordered::object();
    file["format"] = spec->format;
    file["version"] = 1;
    file["id"] = data.id;

    switch (kind) {
    case DocumentKind::Script:
    case DocumentKind::Storyboard:
    case DocumentKind::JsScript: {
        Ordered doc = Ordered::parse(data.documentJson, nullptr, false);
        if (doc.is_discarded() || !doc.is_object()) {
            return Error{Errc::Invalid, "document is not a JSON object", "document"};
        }
        file["document"] = std::move(doc);
        return file.dump(2) + "\n";
    }
    case DocumentKind::Application: {
        Ordered doc = Ordered::parse(data.documentJson, nullptr, false);
        if (doc.is_discarded() || !doc.is_object()) {
            return Error{Errc::Invalid, "application document is not a JSON object", "document"};
        }
        file["description"] = data.description.value_or(std::string());
        file["document"] = std::move(doc);
        return file.dump(2) + "\n";
    }
    case DocumentKind::Timeline: {
        Ordered doc = Ordered::parse(data.documentJson, nullptr, false);
        if (doc.is_discarded() || !doc.is_object()) {
            return Error{Errc::Invalid, "timeline document is not a JSON object", "document"};
        }
        file["fps"] = data.fps.value_or(30);
        file["width"] = data.width.value_or(1920);
        file["height"] = data.height.value_or(1080);
        file["duration_ms"] = data.durationMs.value_or(timelineDurationMsOf(doc));
        file["document"] = std::move(doc);
        return file.dump(2) + "\n";
    }
    case DocumentKind::Workflow: {
        file["description"] = data.description.value_or(std::string());
        Ordered tags = data.tagsJson.empty() ? Ordered::array() : Ordered::parse(data.tagsJson, nullptr, false);
        if (tags.is_discarded() || !tags.is_array()) tags = Ordered::array();
        file["tags"] = std::move(tags);
        file["run_mode"] = data.runMode.has_value() ? Ordered(*data.runMode) : Ordered(nullptr);
        Ordered settings = Ordered::object();
        if (data.settingsJson.has_value() && !data.settingsJson->empty()) {
            Ordered parsed = Ordered::parse(*data.settingsJson, nullptr, false);
            if (!parsed.is_discarded() && !parsed.is_null()) settings = std::move(parsed);
        }
        file["settings"] = std::move(settings);
        if (!data.graphJson.empty()) {
            Ordered graph = Ordered::parse(data.graphJson, nullptr, false);
            if (graph.is_discarded() || !graph.is_object()) {
                return Error{Errc::Invalid, "workflow graph is not a JSON object", "graph"};
            }
            file["graph"] = std::move(graph);
        }
        return file.dump(2) + "\n";
    }
    case DocumentKind::ImageDocument: {
        Ordered doc = Ordered::parse(data.documentJson, nullptr, false);
        if (doc.is_discarded() || !doc.is_object()) {
            return Error{Errc::Invalid, "sketch document is not a JSON object", "document"};
        }
        file["width"] = data.width.value_or(1024);
        file["height"] = data.height.value_or(1024);
        file["background_color"] = data.backgroundColor.value_or(std::string("#ffffff"));
        file["workflow_id"] = data.workflowId.has_value() ? Ordered(*data.workflowId) : Ordered(nullptr);
        file["document"] = std::move(doc);
        return encodeSketchProjectFile(file.dump(2) + "\n");
    }
    }
    return Error{Errc::Unsupported, "unknown document kind", "kind"};
}

Result<ProjectFileData> parseAndValidateDocumentProjectFile(DocumentKind kind, std::string_view fileText,
                                                            std::string_view expectedId) {
    const DocumentFileSpec* spec = documentFileSpec(kind);
    if (spec == nullptr) {
        return Error{Errc::Unsupported, "document kind does not use JSON project files", "kind"};
    }
    std::string decodedSketchText;
    std::string_view jsonText = fileText;
    if (kind == DocumentKind::ImageDocument) {
        auto decoded = decodeSketchProjectFile(fileText);
        if (!decoded) return decoded.error();
        decodedSketchText = std::move(decoded).value();
        jsonText = decodedSketchText;
    }
    Ordered value = Ordered::parse(jsonText, nullptr, false);
    if (value.is_discarded()) {
        return Error{Errc::Conflict, "The project file on disk is not valid JSON", "file_changed"};
    }
    if (!value.is_object()) {
        return Error{Errc::Conflict, "The project file on disk is not a JSON object", "file_changed"};
    }
    const auto fmtIt = value.find("format");
    if (fmtIt == value.end() || !fmtIt->is_string() || fmtIt->get_ref<const std::string&>() != spec->format) {
        return Error{Errc::Conflict,
                     "The project file's \"format\" must be \"" + std::string(spec->format) + "\"",
                     "file_changed"};
    }
    const auto verIt = value.find("version");
    if (verIt == value.end() || !verIt->is_number_integer() || verIt->get<int>() != 1) {
        return Error{Errc::Conflict, "The project file's \"version\" must be 1", "file_changed"};
    }

    ProjectFileData out;
    if (const auto idIt = value.find("id"); idIt != value.end() && !idIt->is_null()) {
        if (!idIt->is_string() || !validDocumentId(idIt->get_ref<const std::string&>())) {
            return Error{Errc::Conflict, "The project file's \"id\" is invalid", "file_changed"};
        }
        out.id = idIt->get<std::string>();
        if (!expectedId.empty() && out.id != expectedId) {
            return Error{Errc::Conflict,
                         "The project file on disk belongs to another document (" + out.id + ")",
                         "file_changed"};
        }
    }

    const std::string_view effectiveId = !out.id.empty() ? std::string_view(out.id) : expectedId;

    if (kind == DocumentKind::Workflow) {
        if (const Ordered* desc = findKey(value, "description"); desc != nullptr && !desc->is_null()) {
            if (!desc->is_string()) {
                return Error{Errc::Conflict, "\"description\" must be a string", "file_changed"};
            }
            out.description = desc->get<std::string>();
        } else {
            out.description = std::string();
        }
        if (const Ordered* tags = findKey(value, "tags"); tags != nullptr && !tags->is_null()) {
            const bool validTags = tags->is_array() && std::all_of(tags->begin(), tags->end(), [](const Ordered& t) {
                                       return t.is_string();
                                   });
            if (!validTags) {
                return Error{Errc::Conflict, "\"tags\" must be a list of strings", "file_changed"};
            }
            out.tagsJson = tags->dump();
        } else {
            out.tagsJson = "[]";
        }
        if (const Ordered* rm = findKey(value, "run_mode"); rm != nullptr && !rm->is_null()) {
            if (!rm->is_string()) {
                return Error{Errc::Conflict, "\"run_mode\" must be a string or null", "file_changed"};
            }
            out.runMode = rm->get<std::string>();
        } else {
            out.runMode = std::string("workflow");
        }
        if (const Ordered* st = findKey(value, "settings"); st != nullptr && !st->is_null()) {
            if (!st->is_object()) {
                return Error{Errc::Conflict, "\"settings\" must be an object or null", "file_changed"};
            }
            out.settingsJson = st->dump();
        }
        const Ordered* graph = findKey(value, "graph");
        if (graph == nullptr || !graph->is_object()) {
            return Error{Errc::Conflict, "\"graph\" must be an object with \"nodes\" and \"edges\" lists",
                         "file_changed"};
        }
        if (auto ok = validateContentJson(kind, effectiveId, *graph); !ok) return ok.error();
        out.graphJson = graph->dump();
        return out;
    }

    const Ordered* doc = findKey(value, "document");
    if (doc == nullptr || !doc->is_object()) {
        return Error{Errc::Conflict, "The project file's \"document\" must be a JSON object", "file_changed"};
    }
    if (auto ok = validateContentJson(kind, effectiveId, *doc); !ok) return ok.error();
    out.documentJson = doc->dump();

    if (kind == DocumentKind::Application) {
        if (const Ordered* desc = findKey(value, "description"); desc != nullptr && !desc->is_null()) {
            if (!desc->is_string()) {
                return Error{Errc::Conflict, "\"description\" must be a string", "file_changed"};
            }
            out.description = desc->get<std::string>();
        }
    } else if (kind == DocumentKind::Timeline) {
        for (const char* setting : {"fps", "width", "height"}) {
            const Ordered* sent = findKey(value, setting);
            if (sent == nullptr || sent->is_null()) continue;
            if (!sent->is_number() || !std::isfinite(sent->get<double>()) || sent->get<double>() <= 0.0) {
                return Error{Errc::Conflict, "\"" + std::string(setting) + "\" must be a positive number",
                             "file_changed"};
            }
            const std::int64_t v = toInt64Number(*sent);
            if (std::string_view(setting) == "fps") out.fps = v;
            else if (std::string_view(setting) == "width") out.width = v;
            else out.height = v;
        }
        out.durationMs = timelineDurationMsOf(*doc);
    } else if (kind == DocumentKind::ImageDocument) {
        for (const char* dim : {"width", "height"}) {
            const Ordered* sent = findKey(value, dim);
            const double num = (sent != nullptr && sent->is_number()) ? sent->get<double>() : 0.0;
            if (!(num > 0.0) || !std::isfinite(num) || num != std::floor(num) || num > 9007199254740991.0) {
                return Error{Errc::Conflict, "\"" + std::string(dim) + "\" must be a positive integer",
                             "file_changed"};
            }
            const auto v = static_cast<std::int64_t>(num);
            if (std::string_view(dim) == "width") out.width = v;
            else out.height = v;
        }
        const Ordered* bg = findKey(value, "background_color");
        if (bg == nullptr || !bg->is_string()) {
            return Error{Errc::Conflict, "\"background_color\" must be a string", "file_changed"};
        }
        out.backgroundColor = bg->get<std::string>();
        const Ordered* wf = findKey(value, "workflow_id");
        if (wf != nullptr && !wf->is_null()) {
            if (!wf->is_string()) {
                return Error{Errc::Conflict, "\"workflow_id\" must be a string or null", "file_changed"};
            }
            out.workflowId = wf->get<std::string>();
        }
    }

    return out;
}

Result<DocumentMergeResult> mergeDocumentProjectFile(DocumentKind kind, const ProjectFileData& base,
                                                     const ProjectFileData& disk,
                                                     const DocumentIncomingEdits& incoming) {
    const DocumentFileSpec* spec = documentFileSpec(kind);
    if (spec == nullptr) {
        return Error{Errc::Unsupported, "document kind does not use JSON project files", "kind"};
    }

    DocumentMergeResult result;
    result.data = base;
    result.data.id = !base.id.empty() ? base.id : disk.id;
    std::vector<std::string> conflicts;

    if (kind == DocumentKind::Workflow) {
        result.data.description = mergeOptionalScalar(base.description, disk.description, incoming.description,
                                                      "description", conflicts);

        // Merge tags as JSON value (list of strings).
        Ordered baseTags = base.tagsJson.empty() ? Ordered::array() : Ordered::parse(base.tagsJson, nullptr, false);
        if (baseTags.is_discarded() || !baseTags.is_array()) baseTags = Ordered::array();
        Ordered diskTags = disk.tagsJson.empty() ? Ordered::array() : Ordered::parse(disk.tagsJson, nullptr, false);
        if (diskTags.is_discarded() || !diskTags.is_array()) diskTags = Ordered::array();
        if (incoming.tagsJson.has_value()) {
            Ordered incTags = Ordered::parse(*incoming.tagsJson, nullptr, false);
            if (incTags.is_discarded() || !incTags.is_array()) {
                return Error{Errc::Invalid, "incoming tags is not a JSON array", "tags"};
            }
            if (Json(diskTags) == Json(incTags) || Json(diskTags) == Json(baseTags)) {
                result.data.tagsJson = incTags.dump();
            } else if (Json(incTags) == Json(baseTags)) {
                result.data.tagsJson = diskTags.dump();
            } else {
                conflicts.push_back("tags");
            }
        } else {
            result.data.tagsJson = diskTags.dump();
        }

        if (incoming.hasRunMode) {
            if (disk.runMode == incoming.runMode || disk.runMode == base.runMode) {
                result.data.runMode = incoming.runMode;
            } else if (incoming.runMode == base.runMode) {
                result.data.runMode = disk.runMode;
            } else {
                conflicts.push_back("run_mode");
            }
        } else {
            result.data.runMode = disk.runMode;
        }

        // Merge settings (nullable JSON object).
        auto parseNullableObj = [](const std::optional<std::string>& raw) -> std::optional<Ordered> {
            if (!raw.has_value() || raw->empty()) return std::nullopt;
            Ordered p = Ordered::parse(*raw, nullptr, false);
            if (p.is_discarded() || p.is_null()) return std::nullopt;
            return p;
        };
        const auto baseSt = parseNullableObj(base.settingsJson);
        const auto diskSt = parseNullableObj(disk.settingsJson);
        const auto incSt = incoming.hasSettings ? parseNullableObj(incoming.settingsJson) : std::nullopt;
        const auto sameOptObj = [](const std::optional<Ordered>& a, const std::optional<Ordered>& b) {
            if (!a.has_value() && !b.has_value()) return true;
            if (!a.has_value() || !b.has_value()) return false;
            return Json(*a) == Json(*b);
        };
        if (!incoming.hasSettings) {
            result.data.settingsJson = diskSt ? std::optional<std::string>(diskSt->dump()) : std::nullopt;
        } else if (sameOptObj(diskSt, incSt) || sameOptObj(diskSt, baseSt)) {
            result.data.settingsJson = incSt ? std::optional<std::string>(incSt->dump()) : std::nullopt;
        } else if (sameOptObj(incSt, baseSt)) {
            result.data.settingsJson = diskSt ? std::optional<std::string>(diskSt->dump()) : std::nullopt;
        } else if (diskSt && incSt && diskSt->is_object() && incSt->is_object() &&
                   (!baseSt || baseSt->is_object())) {
            Ordered mergedSt = mergeObjects(kind, baseSt ? *baseSt : Ordered::object(), *diskSt, *incSt, "settings",
                                            conflicts);
            result.data.settingsJson = mergedSt.dump();
        } else {
            conflicts.push_back("settings");
        }

        // Merge graph.
        Ordered baseGraph = Ordered::parse(base.graphJson, nullptr, false);
        if (baseGraph.is_discarded() || !baseGraph.is_object()) baseGraph = Ordered::object();
        Ordered diskGraph = Ordered::parse(disk.graphJson, nullptr, false);
        if (diskGraph.is_discarded() || !diskGraph.is_object()) {
            return Error{Errc::Conflict, "On-disk workflow graph is not a JSON object", "file_changed"};
        }
        std::optional<Ordered> incGraph;
        if (incoming.graphJson.has_value()) {
            Ordered parsed = Ordered::parse(*incoming.graphJson, nullptr, false);
            if (parsed.is_discarded() || !parsed.is_object()) {
                return Error{Errc::Invalid, "Incoming workflow graph is not a JSON object", "graph"};
            }
            incGraph = std::move(parsed);
        }
        Ordered mergedGraph = mergeObjectBody(kind, baseGraph, diskGraph, incGraph, "graph", conflicts);
        if (!conflicts.empty()) {
            result.merged = false;
            result.conflicts = std::move(conflicts);
            return result;
        }
        if (auto ok = validateContentJson(kind, result.data.id, mergedGraph); !ok) {
            result.merged = false;
            result.conflicts = {"graph"};
            return result;
        }
        result.data.graphJson = mergedGraph.dump();
        result.merged = true;
        return result;
    }

    // Document-based kinds (Script, Storyboard, JsScript, Application, Timeline).
    if (kind == DocumentKind::Application) {
        result.data.description = mergeOptionalScalar(base.description, disk.description, incoming.description,
                                                      "description", conflicts);
    } else if (kind == DocumentKind::Timeline) {
        result.data.fps = mergeOptionalScalar(base.fps, disk.fps, incoming.fps, "fps", conflicts);
        result.data.width = mergeOptionalScalar(base.width, disk.width, incoming.width, "width", conflicts);
        result.data.height = mergeOptionalScalar(base.height, disk.height, incoming.height, "height", conflicts);
    } else if (kind == DocumentKind::ImageDocument) {
        result.data.width = mergeOptionalScalar(base.width, disk.width, incoming.width, "width", conflicts);
        result.data.height = mergeOptionalScalar(base.height, disk.height, incoming.height, "height", conflicts);
        result.data.backgroundColor =
            mergeOptionalScalar(base.backgroundColor, disk.backgroundColor, incoming.backgroundColor, "background_color",
                                conflicts);
        result.data.workflowId = disk.workflowId.has_value() ? disk.workflowId : base.workflowId;
    }

    Ordered baseDoc = Ordered::parse(base.documentJson, nullptr, false);
    if (baseDoc.is_discarded() || !baseDoc.is_object()) baseDoc = Ordered::object();
    Ordered diskDoc = Ordered::parse(disk.documentJson, nullptr, false);
    if (diskDoc.is_discarded() || !diskDoc.is_object()) {
        return Error{Errc::Conflict, "On-disk document is not a JSON object", "file_changed"};
    }
    std::optional<Ordered> incDoc;
    if (incoming.documentJson.has_value()) {
        Ordered parsed = Ordered::parse(*incoming.documentJson, nullptr, false);
        if (parsed.is_discarded() || !parsed.is_object()) {
            return Error{Errc::Invalid, "Incoming document is not a JSON object", "document"};
        }
        incDoc = std::move(parsed);
    }
    Ordered mergedDoc = mergeObjectBody(kind, baseDoc, diskDoc, incDoc, "document", conflicts);
    if (!conflicts.empty()) {
        result.merged = false;
        result.conflicts = std::move(conflicts);
        return result;
    }
    if (auto ok = validateContentJson(kind, result.data.id, mergedDoc); !ok) {
        result.merged = false;
        result.conflicts = {"document"};
        return result;
    }
    if (kind == DocumentKind::Application) {
        if (auto recipeOk = checkApplicationRecipePreserved(base.documentJson, mergedDoc.dump()); !recipeOk) {
            return recipeOk.error();
        }
    }
    result.data.documentJson = mergedDoc.dump();
    if (kind == DocumentKind::Timeline) {
        result.data.durationMs = incoming.durationMs.value_or(timelineDurationMsOf(mergedDoc));
    }
    result.merged = true;
    return result;
}

Result<std::string> mergeTimelineDocumentForSave(std::string_view storedDocJson, std::string_view sentDocJson,
                                                 std::int64_t* outDurationMs) {
    const Ordered stored = Ordered::parse(storedDocJson, nullptr, false);
    if (stored.is_discarded() || !stored.is_object()) {
        return Error{Errc::Corrupt, "the stored timeline document does not decode", "document"};
    }
    const Ordered sentOrder = Ordered::parse(sentDocJson, nullptr, false);
    if (sentOrder.is_discarded() || !sentOrder.is_object()) {
        return Error{Errc::Invalid, "timeline document is not a JSON object", "document"};
    }
    const Json sent = Json(sentOrder);

    static constexpr std::array<std::string_view, 15> kKeys{
        "workingColorSpaceVersion", "dropFrame", "tracks", "trackFolders", "clips", "markers",
        "storyboardMaterializations", "transcript", "scriptEnabled", "tempo", "master", "music", "camera2d", "setup",
        "mediaTracks"};
    Ordered merged = Ordered::object();
    const auto keep = [&](const std::string& key) {
        if (const Ordered* current = findKey(stored, key)) merged[key] = *current;
    };
    for (const std::string_view name : kKeys) {
        const std::string key(name);
        const auto it = sent.find(key);
        if (it != sent.end() && (!it->is_null() || key == "camera2d")) {
            const Ordered* preferred = findKey(sentOrder, key);
            merged[key] = preferred != nullptr ? inOrderOf(*it, *preferred) : Ordered(*it);
        } else {
            keep(key);
        }
    }
    keep("templateId");
    keep("source");
    if (outDurationMs != nullptr) {
        *outDurationMs = timelineDurationMsOf(merged);
    }
    return merged.dump();
}

Result<std::optional<std::string>> validateTimelineOpsJson(std::string_view opsJson) {
    const Json ops = Json::parse(opsJson, nullptr, false);
    if (ops.is_discarded()) {
        return Error{Errc::Invalid, "ops is not valid JSON", "ops"};
    }
    if (ops.is_null()) return std::optional<std::string>();
    if (!ops.is_array()) {
        return Error{Errc::Invalid, "ops must be a list", "ops"};
    }
    for (const Json& op : ops) {
        const auto tool = op.is_object() ? op.find("tool") : op.end();
        const auto input = op.is_object() ? op.find("input") : op.end();
        if (!op.is_object() || tool == op.end() || !tool->is_string() ||
            tool->get_ref<const std::string&>().empty() || input == op.end() || !input->is_object()) {
            return Error{Errc::Invalid, "each op must have a tool name and an input object", "ops"};
        }
    }
    if (ops.empty()) return std::optional<std::string>();
    std::string dumped = ops.dump();
    if (dumped.size() > kMaxEventOpsBytes) return std::optional<std::string>();
    return std::optional<std::string>(std::move(dumped));
}

Result<void> checkApplicationRecipePreserved(std::string_view storedDocJson, std::string_view incomingDocJson) {
    const Ordered stored = Ordered::parse(storedDocJson, nullptr, false);
    if (stored.is_discarded() || !stored.is_object() || !stored.contains("recipe")) return {};
    const Ordered incoming = Ordered::parse(incomingDocJson, nullptr, false);
    if (!incoming.is_discarded() && incoming.is_object() && incoming.contains("recipe")) return {};
    return Error{Errc::Invalid,
                 "Recipe metadata cannot be removed by an ordinary Application document update. Use a Recipe-compatible client.",
                 "document"};
}

} // namespace nodetool::documents
