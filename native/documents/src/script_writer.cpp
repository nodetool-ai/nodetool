#include <nodetool/documents/script_writer.h>

#include <nodetool/protocol/generated/scripts_validators.h>
#include <nodetool/protocol/validation.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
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
constexpr std::string_view kScriptDirectory = "Scripts";
constexpr std::string_view kScriptSuffix = ".script.json";
constexpr std::string_view kScriptFormat = "nodetool.script";

std::string lowerAscii(std::string_view text) {
    std::string out(text);
    std::transform(out.begin(), out.end(), out.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

// One code point of UTF-8 text at `at`, and its byte length. A broken byte is one code point.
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

// `\s` of a JavaScript regular expression (matching save_files.cpp::jsSpace).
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

bool isIdKeyedArrayKey(std::string_view key) noexcept {
    return key == "cast" || key == "sections" || key == "lines" || key == "takes";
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

Ordered mergeObjects(const Ordered& base, const Ordered& disk, const Ordered& incoming,
                     const std::string& path, std::vector<std::string>& conflicts);

Ordered mergeIdArray(const Ordered& baseArr, const Ordered& diskArr, const Ordered& incomingArr,
                     const std::string& path, std::vector<std::string>& conflicts) {
    const IndexedArray base = indexById(baseArr);
    const IndexedArray disk = indexById(diskArr);
    const IndexedArray incoming = indexById(incomingArr);
    if (!base.valid || !disk.valid || !incoming.valid) {
        conflicts.push_back(path);
        return Ordered::array();
    }

    // Check relative ordering of elements present in all three versions.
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

    // Check deletions vs modifications on elements that existed in base.
    std::unordered_set<std::string> keptIds;
    std::map<std::string, Ordered> mergedItems;
    for (const auto& id : base.order) {
        const Ordered* b = base.byId.at(id);
        const auto dIt = disk.byId.find(id);
        const auto iIt = incoming.byId.find(id);
        const bool inDisk = dIt != disk.byId.end();
        const bool inIncoming = iIt != incoming.byId.end();
        if (!inDisk && !inIncoming) {
            continue;
        }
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
            mergedItems.emplace(id, mergeObjects(*b, *d, *i, path + "[" + id + "]", conflicts));
        }
    }

    // Check additions (elements not in base).
    for (const auto& id : incoming.order) {
        if (base.byId.contains(id)) continue;
        const auto dIt = disk.byId.find(id);
        if (dIt != disk.byId.end()) {
            if (!sameJson(dIt->second, incoming.byId.at(id))) {
                conflicts.push_back(path + "[" + id + "]");
                continue;
            }
        }
        keptIds.insert(id);
        mergedItems.emplace(id, *incoming.byId.at(id));
    }
    for (const auto& id : disk.order) {
        if (base.byId.contains(id) || incoming.byId.contains(id)) continue;
        keptIds.insert(id);
        mergedItems.emplace(id, *disk.byId.at(id));
    }

    // Build output preserving insertion positions anchored to surviving neighbors.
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

Ordered mergeObjects(const Ordered& base, const Ordered& disk, const Ordered& incoming,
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
                out[k] = mergeObjects(b != nullptr ? *b : kEmptyObj, *d, *i, childPath, conflicts);
            } else if (isIdKeyedArrayKey(k) && d != nullptr && i != nullptr && d->is_array() && i->is_array() &&
                       (b == nullptr || b->is_array())) {
                out[k] = mergeIdArray(b != nullptr ? *b : kEmptyArr, *d, *i, childPath, conflicts);
            } else {
                conflicts.push_back(childPath);
            }
        }
    }
    return out;
}

} // namespace

std::string scriptFileStem(std::string_view name, std::string_view untitled) {
    std::string cleaned;
    bool space = true;  // drops leading whitespace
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

Result<std::string> allocateScriptFilePath(std::string_view name,
                                           const std::set<std::string>& takenFileNamesLower,
                                           const std::set<std::string>& recordedPathsLower) {
    const std::string stem = scriptFileStem(name);
    for (int n = 1; n <= kMaxFileSuffix; ++n) {
        const std::string fileName =
            (n == 1 ? stem : stem + "-" + std::to_string(n)) + std::string(kScriptSuffix);
        const std::string candidate = std::string(kScriptDirectory) + "/" + fileName;
        if (!safeRelativeKey(candidate)) {
            return Error{Errc::Invalid, "the script file name " + candidate + " is not valid", "file_path"};
        }
        if (takenFileNamesLower.contains(lowerAscii(fileName))) continue;
        if (recordedPathsLower.contains(lowerAscii(candidate))) continue;
        return candidate;
    }
    return Error{Errc::Conflict,
                 "No free file name for \"" + stem + std::string(kScriptSuffix) + "\"",
                 "file_path"};
}

Result<std::string> formatScriptProjectFile(std::string_view id, std::string_view documentJson) {
    Ordered doc = Ordered::parse(documentJson, nullptr, false);
    if (doc.is_discarded() || !doc.is_object()) {
        return Error{Errc::Invalid, "script document is not a JSON object", "document"};
    }
    Ordered file = Ordered::object();
    file["format"] = kScriptFormat;
    file["version"] = 1;
    file["id"] = id;
    file["document"] = std::move(doc);
    return file.dump(2) + "\n";
}

Result<ParsedScriptFile> parseAndValidateScriptProjectFile(std::string_view fileText,
                                                           std::string_view expectedId) {
    Ordered value = Ordered::parse(fileText, nullptr, false);
    if (value.is_discarded()) {
        return Error{Errc::Conflict, "The script file on disk is not valid JSON", "file_changed"};
    }
    if (!value.is_object()) {
        return Error{Errc::Conflict, "The script file on disk is not a JSON object", "file_changed"};
    }
    const auto fmtIt = value.find("format");
    if (fmtIt == value.end() || !fmtIt->is_string() || fmtIt->get_ref<const std::string&>() != kScriptFormat) {
        return Error{Errc::Conflict,
                     "The script file's \"format\" must be \"" + std::string(kScriptFormat) + "\"",
                     "file_changed"};
    }
    const auto verIt = value.find("version");
    if (verIt == value.end() || !verIt->is_number_integer() || verIt->get<int>() != 1) {
        return Error{Errc::Conflict, "The script file's \"version\" must be 1", "file_changed"};
    }
    ParsedScriptFile out;
    if (const auto idIt = value.find("id"); idIt != value.end() && !idIt->is_null()) {
        if (!idIt->is_string() || !validDocumentId(idIt->get_ref<const std::string&>())) {
            return Error{Errc::Conflict, "The script file's \"id\" is invalid", "file_changed"};
        }
        out.id = idIt->get<std::string>();
        if (!expectedId.empty() && out.id != expectedId) {
            return Error{Errc::Conflict,
                         "The script file on disk belongs to another script (" + out.id + ")",
                         "file_changed"};
        }
    }
    const auto docIt = value.find("document");
    if (docIt == value.end() || !docIt->is_object()) {
        return Error{Errc::Conflict, "The script file's \"document\" must be a JSON object", "file_changed"};
    }
    const auto validated = protocol::scripts::validate_scriptDocument(Json(*docIt));
    if (!validated.success) {
        std::string details = "\"document\" on disk is not a valid script document";
        if (!validated.issues.empty()) {
            const auto& first = validated.issues.front();
            const std::string issuePath = protocol::formatIssuePath(first.path);
            details += ": " + (issuePath.empty() ? std::string("document") : issuePath) + " " + first.message;
        }
        return Error{Errc::Conflict, std::move(details), "file_changed"};
    }
    out.documentJson = docIt->dump();
    return out;
}

Result<ScriptMergeResult> mergeScriptDocuments(std::string_view baseDocumentJson,
                                               std::string_view diskDocumentJson,
                                               std::optional<std::string_view> incomingDocumentJson) {
    Ordered baseOrd = Ordered::parse(baseDocumentJson, nullptr, false);
    if (baseOrd.is_discarded() || !baseOrd.is_object()) {
        baseOrd = Ordered::object();
    }
    Ordered diskOrd = Ordered::parse(diskDocumentJson, nullptr, false);
    if (diskOrd.is_discarded() || !diskOrd.is_object()) {
        return Error{Errc::Conflict, "On-disk script document is not a JSON object", "file_changed"};
    }
    std::optional<Ordered> incomingOrd;
    if (incomingDocumentJson.has_value()) {
        Ordered parsed = Ordered::parse(*incomingDocumentJson, nullptr, false);
        if (parsed.is_discarded() || !parsed.is_object()) {
            return Error{Errc::Invalid, "Incoming script document is not a JSON object", "document"};
        }
        incomingOrd = std::move(parsed);
    }

    const Json baseJ = Json(baseOrd);
    const Json diskJ = Json(diskOrd);

    // Formatting-only external difference (R2): keep incoming (or disk if metadata-only).
    if (diskJ == baseJ) {
        const Ordered& chosen = incomingOrd ? *incomingOrd : diskOrd;
        return ScriptMergeResult{true, chosen.dump(), {}};
    }

    // Metadata-only save (or incoming did not modify document): adopt the validated disk edit.
    if (!incomingOrd.has_value() || Json(*incomingOrd) == baseJ) {
        return ScriptMergeResult{true, diskOrd.dump(), {}};
    }

    // Identical semantic edits on both sides.
    if (diskJ == Json(*incomingOrd)) {
        return ScriptMergeResult{true, incomingOrd->dump(), {}};
    }

    std::vector<std::string> conflicts;
    Ordered merged = mergeObjects(baseOrd, diskOrd, *incomingOrd, "document", conflicts);
    if (!conflicts.empty()) {
        return ScriptMergeResult{false, {}, std::move(conflicts)};
    }
    const auto validated = protocol::scripts::validate_scriptDocument(Json(merged));
    if (!validated.success) {
        return ScriptMergeResult{false, {}, {"document"}};
    }
    return ScriptMergeResult{true, merged.dump(), {}};
}

} // namespace nodetool::documents
