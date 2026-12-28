#include "script_core.h"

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

namespace nodetool::document_cores::script {

namespace {

namespace savejson = nodetool::document_cores::savejson;
using Ordered = savejson::Ordered;

struct OpError {
    std::string code;
    std::string message;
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

ScriptOpOutcome makeOutcomeError(
    std::string code,
    std::string message,
    std::int64_t revision,
    std::optional<std::size_t> failedIndex = std::nullopt) {
    ScriptOpOutcome out;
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

std::string trimCopy(std::string_view input) {
    std::size_t start = 0;
    while (start < input.size() && (input[start] == ' ' || input[start] == '\t' ||
                                    input[start] == '\r' || input[start] == '\n')) {
        ++start;
    }
    std::size_t end = input.size();
    while (end > start && (input[end - 1U] == ' ' || input[end - 1U] == '\t' ||
                           input[end - 1U] == '\r' || input[end - 1U] == '\n')) {
        --end;
    }
    return std::string(input.substr(start, end - start));
}

bool isLowerHexOfLength(std::string_view s, std::size_t len) {
    if (s.size() != len) {
        return false;
    }
    for (const char c : s) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
            return false;
        }
    }
    return true;
}

enum class ResolveStatus {
    Found,
    NotFound,
    Ambiguous,
};

struct ResolveResult {
    ResolveStatus status = ResolveStatus::NotFound;
    std::string id;
};

ResolveResult resolveIdDetailed(std::string_view input, const std::vector<std::string>& authorized) {
    if (input.empty()) {
        return {ResolveStatus::NotFound, {}};
    }
    for (const auto& id : authorized) {
        if (id == input) {
            return {ResolveStatus::Found, id};
        }
    }
    if (!isLowerHexOfLength(input, 12U)) {
        return {ResolveStatus::NotFound, {}};
    }
    std::optional<std::string> match;
    for (const auto& id : authorized) {
        if (isLowerHexOfLength(id, 32U) && std::string_view(id).starts_with(input)) {
            if (match.has_value()) {
                return {ResolveStatus::Ambiguous, {}};
            }
            match = id;
        }
    }
    if (match.has_value()) {
        return {ResolveStatus::Found, std::move(*match)};
    }
    return {ResolveStatus::NotFound, {}};
}

OpExecResult makeResolveError(ResolveStatus status, std::string_view label) {
    if (status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", std::string(label) + " id prefix is ambiguous");
    }
    return makeOpError("not_found", std::string(label) + " not found");
}

bool isFiniteNumber(const Ordered& val) {
    return val.is_number() && std::isfinite(val.get<double>());
}

bool isNonNegativeInt(const Ordered& val, std::int64_t& out) {
    if (val.is_number_integer()) {
        const auto v = val.get<std::int64_t>();
        if (v >= 0) {
            out = v;
            return true;
        }
        return false;
    }
    if (val.is_number_unsigned()) {
        const auto v = val.get<std::uint64_t>();
        if (v <= static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max())) {
            out = static_cast<std::int64_t>(v);
            return true;
        }
        return false;
    }
    if (val.is_number_float()) {
        const double d = val.get<double>();
        if (std::isfinite(d) && d >= 0.0 && d <= static_cast<double>(std::numeric_limits<int>::max()) &&
            std::floor(d) == d) {
            out = static_cast<std::int64_t>(d);
            return true;
        }
    }
    return false;
}

bool isSignedInt(const Ordered& val, std::int64_t& out) {
    if (val.is_number_integer()) {
        out = val.get<std::int64_t>();
        return true;
    }
    if (val.is_number_unsigned()) {
        const auto v = val.get<std::uint64_t>();
        if (v <= static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max())) {
            out = static_cast<std::int64_t>(v);
            return true;
        }
        return false;
    }
    if (val.is_number_float()) {
        const double d = val.get<double>();
        if (std::isfinite(d) && std::floor(d) == d &&
            d >= static_cast<double>(std::numeric_limits<int>::min()) &&
            d <= static_cast<double>(std::numeric_limits<int>::max())) {
            out = static_cast<std::int64_t>(d);
            return true;
        }
    }
    return false;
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

bool isEnvelopeKey(std::string_view key) {
    return key == "id" || key == "projectId" || key == "name" ||
           key == "timelineId" || key == "storyboardId" ||
           key == "createdAt" || key == "updatedAt";
}

Ordered& innerDocRef(Ordered& root, bool wrapped) {
    return wrapped ? root["document"] : root;
}

const Ordered& innerDocConstRef(const Ordered& root, bool wrapped) {
    return wrapped ? root.at("document") : root;
}

bool validateVoiceBinding(const Ordered& val) {
    if (val.is_null()) {
        return true;
    }
    if (!val.is_object()) {
        return false;
    }
    const auto provIt = val.find("provider");
    const auto modelIt = val.find("model");
    const auto voiceIt = val.find("voice");
    if (provIt == val.end() || !provIt->is_string() || trimCopy(provIt->get<std::string>()).empty()) {
        return false;
    }
    if (modelIt == val.end() || !modelIt->is_string() || trimCopy(modelIt->get<std::string>()).empty()) {
        return false;
    }
    if (voiceIt == val.end() || !voiceIt->is_string()) {
        return false;
    }
    const auto settingsIt = val.find("settings");
    if (settingsIt != val.end() && !settingsIt->is_object()) {
        return false;
    }
    return true;
}

bool validateLineTakes(const Ordered& line, std::string& errorOut) {
    const auto takesIt = line.find("takes");
    if (takesIt == line.end()) {
        return true;
    }
    if (!takesIt->is_array()) {
        errorOut = "Script line takes must be an array";
        return false;
    }
    std::unordered_set<std::string> takeIds;
    for (const auto& take : *takesIt) {
        if (!take.is_object()) {
            errorOut = "Each script take must be an object";
            return false;
        }
        const auto tidIt = take.find("id");
        if (tidIt == take.end() || !tidIt->is_string() || trimCopy(tidIt->get<std::string>()).empty() ||
            !takeIds.insert(tidIt->get<std::string>()).second) {
            errorOut = "Each script take requires a unique non-empty id";
            return false;
        }
    }
    return true;
}

bool validateScriptInnerDocument(const Ordered& doc, std::string& errorOut) {
    if (!doc.is_object()) {
        errorOut = "Script document must be a JSON object";
        return false;
    }
    const auto sectionsIt = doc.find("sections");
    if (sectionsIt == doc.end() || !sectionsIt->is_array()) {
        errorOut = "Script document requires a sections array";
        return false;
    }
    const auto castIt = doc.find("cast");
    if (castIt != doc.end() && !castIt->is_array()) {
        errorOut = "Script document cast must be an array";
        return false;
    }

    std::unordered_set<std::string> sectionIds;
    std::unordered_set<std::string> lineIds;
    for (const auto& sec : *sectionsIt) {
        if (!sec.is_object()) {
            errorOut = "Each script section must be an object";
            return false;
        }
        const std::string sid = getStringOr(sec, "id");
        if (trimCopy(sid).empty() || !sectionIds.insert(sid).second) {
            errorOut = "Each script section requires a unique non-empty id";
            return false;
        }
        const auto linesIt = sec.find("lines");
        if (linesIt == sec.end() || !linesIt->is_array()) {
            errorOut = "Each script section requires a lines array";
            return false;
        }
        for (const auto& line : *linesIt) {
            if (!line.is_object()) {
                errorOut = "Each script line must be an object";
                return false;
            }
            const std::string lid = getStringOr(line, "id");
            if (trimCopy(lid).empty() || !lineIds.insert(lid).second) {
                errorOut = "Each script line requires a unique non-empty id";
                return false;
            }
            if (!validateLineTakes(line, errorOut)) {
                return false;
            }
        }
    }
    if (castIt != doc.end()) {
        std::unordered_set<std::string> speakerIds;
        for (const auto& sp : *castIt) {
            if (!sp.is_object()) {
                errorOut = "Each script speaker must be an object";
                return false;
            }
            const std::string spId = getStringOr(sp, "id");
            if (trimCopy(spId).empty() || !speakerIds.insert(spId).second) {
                errorOut = "Each script speaker requires a unique non-empty id";
                return false;
            }
        }
    }
    return true;
}

std::vector<std::string> collectSectionIds(const Ordered& innerDoc) {
    std::vector<std::string> ids;
    const auto it = innerDoc.find("sections");
    if (it != innerDoc.end() && it->is_array()) {
        ids.reserve(it->size());
        for (const auto& sec : *it) {
            ids.push_back(getStringOr(sec, "id"));
        }
    }
    return ids;
}

std::vector<std::string> collectLineIds(const Ordered& innerDoc) {
    std::vector<std::string> ids;
    const auto it = innerDoc.find("sections");
    if (it != innerDoc.end() && it->is_array()) {
        for (const auto& sec : *it) {
            const auto linesIt = sec.find("lines");
            if (linesIt != sec.end() && linesIt->is_array()) {
                for (const auto& line : *linesIt) {
                    ids.push_back(getStringOr(line, "id"));
                }
            }
        }
    }
    return ids;
}

std::vector<std::string> collectSpeakerIds(const Ordered& innerDoc) {
    std::vector<std::string> ids;
    const auto it = innerDoc.find("cast");
    if (it != innerDoc.end() && it->is_array()) {
        ids.reserve(it->size());
        for (const auto& sp : *it) {
            ids.push_back(getStringOr(sp, "id"));
        }
    }
    return ids;
}

std::vector<std::string> collectTakeIds(const Ordered& line) {
    std::vector<std::string> ids;
    const auto it = line.find("takes");
    if (it != line.end() && it->is_array()) {
        ids.reserve(it->size());
        for (const auto& take : *it) {
            ids.push_back(getStringOr(take, "id"));
        }
    }
    return ids;
}

struct LinePosition {
    std::size_t sectionIndex = 0;
    std::size_t lineIndex = 0;
    bool found = false;
};

LinePosition findLinePosition(const Ordered& innerDoc, std::string_view lineId) {
    const auto secIt = innerDoc.find("sections");
    if (secIt == innerDoc.end() || !secIt->is_array()) {
        return {};
    }
    for (std::size_t i = 0; i < secIt->size(); ++i) {
        const auto& sec = (*secIt)[i];
        const auto linesIt = sec.find("lines");
        if (linesIt == sec.end() || !linesIt->is_array()) {
            continue;
        }
        for (std::size_t j = 0; j < linesIt->size(); ++j) {
            if (getStringOr((*linesIt)[j], "id") == lineId) {
                return {i, j, true};
            }
        }
    }
    return {};
}

std::optional<std::size_t> findSectionIndex(const Ordered& innerDoc, std::string_view sectionId) {
    const auto secIt = innerDoc.find("sections");
    if (secIt == innerDoc.end() || !secIt->is_array()) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < secIt->size(); ++i) {
        if (getStringOr((*secIt)[i], "id") == sectionId) {
            return i;
        }
    }
    return std::nullopt;
}

std::optional<std::size_t> findSpeakerIndex(const Ordered& innerDoc, std::string_view speakerId) {
    const auto castIt = innerDoc.find("cast");
    if (castIt == innerDoc.end() || !castIt->is_array()) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < castIt->size(); ++i) {
        if (getStringOr((*castIt)[i], "id") == speakerId) {
            return i;
        }
    }
    return std::nullopt;
}

Ordered makeContinuedLine(
    const Ordered& source,
    const std::string& newId,
    const std::string& text,
    const std::vector<std::string_view>& copiedFields) {
    Ordered line = Ordered::object();
    line["id"] = newId;
    line["text"] = text;
    const auto spIt = source.find("speakerId");
    if (spIt != source.end() && spIt->is_string()) {
        line["speakerId"] = *spIt;
    } else {
        line["speakerId"] = nullptr;
    }
    line["takes"] = Ordered::array();
    line["currentTakeId"] = nullptr;
    for (const auto field : copiedFields) {
        const auto it = source.find(std::string(field));
        if (it != source.end()) {
            line[std::string(field)] = *it;
        }
    }
    return line;
}

// ── ScriptDocumentDelta calculation & application ───────────────────────────

struct IndexedRows {
    std::vector<std::string> ids;
    std::unordered_map<std::string, Ordered> byId;

    void add(Ordered row) {
        std::string id = getStringOr(row, "id");
        row.erase("id");
        ids.push_back(id);
        byId.insert_or_assign(std::move(id), std::move(row));
    }
};

struct IndexedSections {
    IndexedRows sections;
    IndexedRows lines;
    std::unordered_map<std::string, std::vector<std::string>> lineOrder;
};

IndexedRows indexSimpleRows(const Ordered& arr) {
    IndexedRows rows;
    if (!arr.is_array()) {
        return rows;
    }
    for (const auto& item : arr) {
        if (item.is_object()) {
            rows.add(item);
        }
    }
    return rows;
}

IndexedSections indexSections(const Ordered& sectionsArr) {
    IndexedSections out;
    if (!sectionsArr.is_array()) {
        return out;
    }
    for (const auto& item : sectionsArr) {
        if (!item.is_object()) {
            continue;
        }
        Ordered sec = item;
        const std::string sid = getStringOr(sec, "id");
        std::vector<std::string> order;
        const auto linesIt = sec.find("lines");
        if (linesIt != sec.end() && linesIt->is_array()) {
            order.reserve(linesIt->size());
            for (const auto& lineVal : *linesIt) {
                if (lineVal.is_object()) {
                    order.push_back(getStringOr(lineVal, "id"));
                    out.lines.add(lineVal);
                }
            }
        }
        sec.erase("lines");
        out.lineOrder.insert_or_assign(sid, std::move(order));
        out.sections.add(std::move(sec));
    }
    return out;
}

Ordered computeRowDelta(const IndexedRows& before, const IndexedRows& after, bool ordered) {
    Ordered removed = Ordered::array();
    for (const auto& id : before.ids) {
        if (after.byId.find(id) == after.byId.end()) {
            removed.push_back(id);
        }
    }

    Ordered fields = Ordered::array();
    for (const auto& id : after.ids) {
        const auto& afterRow = after.byId.at(id);
        const auto prevIt = before.byId.find(id);
        Ordered setObj = Ordered::object();
        Ordered unsetArr = Ordered::array();
        if (prevIt == before.byId.end()) {
            setObj = afterRow;
        } else {
            if (prevIt->second == afterRow) {
                continue;
            }
            for (const auto& [k, v] : afterRow.items()) {
                const auto oldIt = prevIt->second.find(k);
                if (oldIt == prevIt->second.end() || *oldIt != v) {
                    setObj[k] = v;
                }
            }
            for (const auto& [k, v] : prevIt->second.items()) {
                (void)v;
                if (!afterRow.contains(k)) {
                    unsetArr.push_back(k);
                }
            }
        }
        Ordered entry = Ordered::object();
        entry["id"] = id;
        entry["set"] = std::move(setObj);
        entry["unset"] = std::move(unsetArr);
        fields.push_back(std::move(entry));
    }

    Ordered delta = Ordered::object();
    if (!removed.empty()) {
        delta["removed"] = std::move(removed);
    }
    if (!fields.empty()) {
        delta["fields"] = std::move(fields);
    }
    if (ordered && before.ids != after.ids) {
        Ordered orderArr = Ordered::array();
        for (const auto& id : after.ids) {
            orderArr.push_back(id);
        }
        delta["order"] = std::move(orderArr);
    }
    return delta;
}

Ordered extractMetaMap(const Ordered& root, bool wrapped) {
    Ordered meta = Ordered::object();
    if (wrapped) {
        for (const auto& [k, v] : root.items()) {
            if (k != "document") {
                meta[k] = v;
            }
        }
    }
    const Ordered& inner = innerDocConstRef(root, wrapped);
    for (const auto& [k, v] : inner.items()) {
        if (k != "sections" && k != "cast") {
            meta[k] = v;
        }
    }
    return meta;
}

Ordered computeScriptDelta(const Ordered& before, const Ordered& after, bool wrapped) {
    if (before == after) {
        return Ordered::object();
    }
    const Ordered& beforeInner = innerDocConstRef(before, wrapped);
    const Ordered& afterInner = innerDocConstRef(after, wrapped);

    const IndexedSections beforeIdx = indexSections(beforeInner.at("sections"));
    const IndexedSections afterIdx = indexSections(afterInner.at("sections"));

    const bool beforeHasCast = beforeInner.contains("cast");
    const bool afterHasCast = afterInner.contains("cast");
    const Ordered emptyArr = Ordered::array();
    const IndexedRows beforeCast = indexSimpleRows(beforeHasCast ? beforeInner.at("cast") : emptyArr);
    const IndexedRows afterCast = indexSimpleRows(afterHasCast ? afterInner.at("cast") : emptyArr);

    Ordered sectionsDelta = computeRowDelta(beforeIdx.sections, afterIdx.sections, true);
    Ordered linesDelta = computeRowDelta(beforeIdx.lines, afterIdx.lines, false);
    Ordered castDelta = computeRowDelta(beforeCast, afterCast, true);
    if (beforeHasCast != afterHasCast) {
        castDelta["present"] = afterHasCast;
    }

    Ordered lineOrderDelta = Ordered::array();
    for (const auto& sid : afterIdx.sections.ids) {
        const auto& afterIds = afterIdx.lineOrder.at(sid);
        const auto prevIt = beforeIdx.lineOrder.find(sid);
        if (prevIt == beforeIdx.lineOrder.end() || prevIt->second != afterIds) {
            Ordered entry = Ordered::object();
            entry["sectionId"] = sid;
            Ordered idsArr = Ordered::array();
            for (const auto& lid : afterIds) {
                idsArr.push_back(lid);
            }
            entry["ids"] = std::move(idsArr);
            lineOrderDelta.push_back(std::move(entry));
        }
    }

    const Ordered beforeMeta = extractMetaMap(before, wrapped);
    const Ordered afterMeta = extractMetaMap(after, wrapped);
    Ordered metaSet = Ordered::object();
    Ordered metaUnset = Ordered::array();
    for (const auto& [k, v] : afterMeta.items()) {
        const auto oldIt = beforeMeta.find(k);
        if (oldIt == beforeMeta.end() || *oldIt != v) {
            metaSet[k] = v;
        }
    }
    for (const auto& [k, v] : beforeMeta.items()) {
        (void)v;
        if (!afterMeta.contains(k)) {
            metaUnset.push_back(k);
        }
    }

    Ordered delta = Ordered::object();
    if (!sectionsDelta.empty()) {
        delta["sections"] = std::move(sectionsDelta);
    }
    if (!linesDelta.empty()) {
        delta["lines"] = std::move(linesDelta);
    }
    if (!castDelta.empty()) {
        delta["cast"] = std::move(castDelta);
    }
    if (!lineOrderDelta.empty()) {
        delta["lineOrder"] = std::move(lineOrderDelta);
    }
    if (!metaSet.empty() || !metaUnset.empty()) {
        Ordered metaDelta = Ordered::object();
        metaDelta["set"] = std::move(metaSet);
        metaDelta["unset"] = std::move(metaUnset);
        delta["meta"] = std::move(metaDelta);
    }
    if (!delta.empty()) {
        Ordered out = Ordered::object();
        out["kind"] = "script";
        for (auto& [k, v] : delta.items()) {
            out[k] = std::move(v);
        }
        return out;
    }
    return Ordered::object();
}

bool applyCollectionDeltaInPlace(
    std::vector<std::string>& order,
    std::unordered_map<std::string, Ordered>& byId,
    const Ordered& rowDelta,
    std::string_view label,
    bool forbidLinesField,
    bool allowPresent,
    std::unordered_set<std::string>* removedOut,
    std::string& errorCode,
    std::string& errorMessage) {
    if (!rowDelta.is_object()) {
        errorCode = "invalid_argument";
        errorMessage = std::string(label) + " delta must be an object";
        return false;
    }

    const auto remIt = rowDelta.find("removed");
    if (remIt != rowDelta.end()) {
        if (!remIt->is_array()) {
            errorCode = "invalid_argument";
            errorMessage = std::string(label) + ".removed must be an array";
            return false;
        }
        std::unordered_set<std::string> remSet;
        for (const auto& v : *remIt) {
            if (!v.is_string() || trimCopy(v.get<std::string>()).empty()) {
                errorCode = "invalid_argument";
                errorMessage = std::string(label) + ".removed entries must be non-empty strings";
                return false;
            }
            const std::string id = v.get<std::string>();
            remSet.insert(id);
            byId.erase(id);
            if (removedOut != nullptr) {
                removedOut->insert(id);
            }
        }
        std::vector<std::string> keptIds;
        keptIds.reserve(order.size());
        for (const auto& id : order) {
            if (remSet.find(id) == remSet.end()) {
                keptIds.push_back(id);
            }
        }
        order = std::move(keptIds);
    }

    const auto fieldsIt = rowDelta.find("fields");
    if (fieldsIt != rowDelta.end()) {
        if (!fieldsIt->is_array()) {
            errorCode = "invalid_argument";
            errorMessage = std::string(label) + ".fields must be an array";
            return false;
        }
        for (const auto& entry : *fieldsIt) {
            if (!entry.is_object()) {
                errorCode = "invalid_argument";
                errorMessage = std::string(label) + ".fields entries must be objects";
                return false;
            }
            const auto idIt = entry.find("id");
            if (idIt == entry.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
                errorCode = "invalid_argument";
                errorMessage = std::string(label) + ".fields entry requires a non-empty string id";
                return false;
            }
            const std::string id = idIt->get<std::string>();
            auto existing = byId.find(id);
            if (existing == byId.end()) {
                Ordered fresh = Ordered::object();
                fresh["id"] = id;
                order.push_back(id);
                existing = byId.emplace(id, std::move(fresh)).first;
            }
            const auto setIt = entry.find("set");
            if (setIt != entry.end()) {
                if (!setIt->is_object()) {
                    errorCode = "invalid_argument";
                    errorMessage = std::string(label) + ".fields.set must be an object";
                    return false;
                }
                for (const auto& [k, v] : setIt->items()) {
                    if (k == "id" || (forbidLinesField && k == "lines")) {
                        errorCode = "invalid_argument";
                        errorMessage = std::string(label) + ".fields.set cannot overwrite " + k;
                        return false;
                    }
                    existing->second[k] = v;
                }
            }
            const auto unsetIt = entry.find("unset");
            if (unsetIt != entry.end()) {
                if (!unsetIt->is_array()) {
                    errorCode = "invalid_argument";
                    errorMessage = std::string(label) + ".fields.unset must be an array";
                    return false;
                }
                for (const auto& k : *unsetIt) {
                    if (!k.is_string()) {
                        errorCode = "invalid_argument";
                        errorMessage = std::string(label) + ".fields.unset entries must be strings";
                        return false;
                    }
                    const std::string key = k.get<std::string>();
                    if (key == "id" || (forbidLinesField && key == "lines")) {
                        errorCode = "invalid_argument";
                        errorMessage = std::string(label) + ".fields.unset cannot remove " + key;
                        return false;
                    }
                    existing->second.erase(key);
                }
            }
        }
    }

    const auto orderIt = rowDelta.find("order");
    if (orderIt != rowDelta.end()) {
        if (!orderIt->is_array()) {
            errorCode = "invalid_argument";
            errorMessage = std::string(label) + ".order must be an array";
            return false;
        }
        std::vector<std::string> nextIds;
        nextIds.reserve(orderIt->size());
        std::unordered_set<std::string> seen;
        for (const auto& idVal : *orderIt) {
            if (!idVal.is_string() || trimCopy(idVal.get<std::string>()).empty()) {
                errorCode = "invalid_argument";
                errorMessage = std::string(label) + ".order entries must be non-empty strings";
                return false;
            }
            const std::string id = idVal.get<std::string>();
            if (!seen.insert(id).second) {
                errorCode = "invalid_argument";
                errorMessage = std::string(label) + ".order contains duplicate id: " + id;
                return false;
            }
            if (byId.find(id) == byId.end()) {
                errorCode = "invalid_argument";
                errorMessage = std::string(label) + ".order references unknown or removed id: " + id;
                return false;
            }
            nextIds.push_back(id);
        }
        if (nextIds.size() != byId.size()) {
            errorCode = "invalid_argument";
            errorMessage = std::string(label) + ".order must be an exact permutation of surviving and inserted ids";
            return false;
        }
        order = std::move(nextIds);
    }

    const auto presentIt = rowDelta.find("present");
    if (presentIt != rowDelta.end() && !allowPresent) {
        errorCode = "invalid_argument";
        errorMessage = std::string(label) + ".present is not supported";
        return false;
    }
    return true;
}

// ── Individual Script Op Reducers (27 canonical ops) ────────────────────────

OpExecResult execAddScriptLine(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    Ordered& inner = innerDocRef(doc, wrapped);
    OpExecResult res;

    std::string lineId;
    const auto lidIt = op.find("lineId");
    if (lidIt != op.end()) {
        if (!lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "addScriptLine.lineId must be a non-empty string");
        }
        lineId = lidIt->get<std::string>();
    } else {
        lineId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["line"] = lineId;
    }
    if (findLinePosition(inner, lineId).found) {
        return makeOpError("duplicate_id", "Script line id already exists: " + lineId);
    }

    Ordered line = Ordered::object();
    line["id"] = lineId;
    line["text"] = "";
    line["takes"] = Ordered::array();

    auto& sections = inner["sections"];
    const auto secIdIt = op.find("sectionId");
    if (secIdIt != op.end()) {
        if (!secIdIt->is_string() || trimCopy(secIdIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "addScriptLine.sectionId must be a non-empty string");
        }
        const auto resolvedSec = resolveIdDetailed(secIdIt->get<std::string>(), collectSectionIds(inner));
        if (resolvedSec.status != ResolveStatus::Found) {
            return makeResolveError(resolvedSec.status, "Script section");
        }
        const auto secIdx = findSectionIndex(inner, resolvedSec.id);
        if (!secIdx.has_value()) {
            return makeOpError("not_found", "Script section not found");
        }
        sections[*secIdx]["lines"].push_back(std::move(line));
        res.changed = true;
        return res;
    }

    if (sections.empty()) {
        std::string sectionId;
        const auto newSecIt = op.find("newSectionId");
        if (newSecIt != op.end()) {
            if (!newSecIt->is_string() || trimCopy(newSecIt->get<std::string>()).empty()) {
                return makeOpError("invalid_argument", "addScriptLine.newSectionId must be a non-empty string");
            }
            sectionId = newSecIt->get<std::string>();
        } else {
            sectionId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
            res.idMap["section"] = sectionId;
        }
        if (findSectionIndex(inner, sectionId).has_value()) {
            return makeOpError("duplicate_id", "Script section id already exists: " + sectionId);
        }
        Ordered sec = Ordered::object();
        sec["id"] = sectionId;
        Ordered linesArr = Ordered::array();
        linesArr.push_back(std::move(line));
        sec["lines"] = std::move(linesArr);
        sections.push_back(std::move(sec));
    } else {
        sections[sections.size() - 1U]["lines"].push_back(std::move(line));
    }
    res.changed = true;
    return res;
}

OpExecResult execPatchScriptLineText(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    const auto textIt = op.find("text");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "patchScriptLineText.lineId must be a non-empty string");
    }
    if (textIt == op.end() || !textIt->is_string()) {
        return makeOpError("invalid_argument", "patchScriptLineText.text must be a string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }
    auto& line = inner["sections"][pos.sectionIndex]["lines"][pos.lineIndex];
    OpExecResult res;
    if (line.contains("text") && line["text"] == *textIt) {
        res.changed = false;
        return res;
    }
    line["text"] = *textIt;
    res.changed = true;
    return res;
}

OpExecResult execPatchScriptLine(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    const auto patchIt = op.find("patch");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "patchScriptLine.lineId must be a non-empty string");
    }
    if (patchIt == op.end() || !patchIt->is_object()) {
        return makeOpError("invalid_argument", "patchScriptLine.patch must be an object");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }

    auto& line = inner["sections"][pos.sectionIndex]["lines"][pos.lineIndex];
    const auto speakerIds = collectSpeakerIds(inner);
    const auto takeIds = collectTakeIds(line);
    std::optional<Ordered> resolvedSpeaker;
    std::optional<Ordered> resolvedTake;

    // Validate and canonicalize all patch fields before mutating
    for (const auto& [k, v] : patchIt->items()) {
        if (k == "text") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "patchScriptLine.patch.text must be a string");
            }
        } else if (k == "speakerId") {
            if (v.is_null()) {
                resolvedSpeaker = Ordered(nullptr);
            } else if (v.is_string() && !trimCopy(v.get<std::string>()).empty()) {
                const auto spRes = resolveIdDetailed(v.get<std::string>(), speakerIds);
                if (spRes.status != ResolveStatus::Found) {
                    return makeResolveError(spRes.status, "Script speaker");
                }
                resolvedSpeaker = Ordered(spRes.id);
            } else {
                return makeOpError("invalid_argument", "patchScriptLine.patch.speakerId must be non-empty string or null");
            }
        } else if (k == "currentTakeId") {
            if (v.is_null()) {
                resolvedTake = Ordered(nullptr);
            } else if (v.is_string() && !trimCopy(v.get<std::string>()).empty()) {
                const auto tRes = resolveIdDetailed(v.get<std::string>(), takeIds);
                if (tRes.status != ResolveStatus::Found) {
                    return makeResolveError(tRes.status, "Script take");
                }
                resolvedTake = Ordered(tRes.id);
            } else {
                return makeOpError("invalid_argument", "patchScriptLine.patch.currentTakeId must be non-empty string or null");
            }
        } else if (k == "direction") {
            if (!v.is_null() && !v.is_string()) {
                return makeOpError("invalid_argument", "patchScriptLine.patch.direction must be string or null");
            }
        } else if (k == "pauseAfterMs" || k == "targetDurationMs") {
            if (!v.is_null() && (!isFiniteNumber(v) || v.get<double>() < 0.0)) {
                return makeOpError("invalid_argument", "patchScriptLine.patch." + k + " must be non-negative finite number or null");
            }
        } else if (k == "voiceOverride") {
            if (!validateVoiceBinding(v)) {
                return makeOpError("invalid_argument", "patchScriptLine.patch.voiceOverride is invalid");
            }
        } else {
            return makeOpError("invalid_argument", "Unsupported patchScriptLine field: " + k);
        }
    }

    const Ordered before = line;
    for (const auto& [k, v] : patchIt->items()) {
        if ((k == "direction" || k == "pauseAfterMs" || k == "targetDurationMs") && v.is_null()) {
            line.erase(k);
        } else if (k == "speakerId" && resolvedSpeaker.has_value()) {
            line[k] = *resolvedSpeaker;
        } else if (k == "currentTakeId" && resolvedTake.has_value()) {
            line[k] = *resolvedTake;
        } else {
            line[k] = v;
        }
    }
    OpExecResult res;
    res.changed = (line != before);
    return res;
}

OpExecResult execRemoveEmptyScriptLine(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeEmptyScriptLine.lineId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }
    auto& lines = inner["sections"][pos.sectionIndex]["lines"];
    const auto& line = lines[pos.lineIndex];
    OpExecResult res;
    const auto textIt = line.find("text");
    if (textIt == line.end() || !textIt->is_string() || !textIt->get<std::string>().empty()) {
        res.changed = false;
        return res;
    }
    lines.erase(lines.begin() + static_cast<std::ptrdiff_t>(pos.lineIndex));
    res.changed = true;
    return res;
}

OpExecResult execRemoveScriptLine(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeScriptLine.lineId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }
    auto& lines = inner["sections"][pos.sectionIndex]["lines"];
    lines.erase(lines.begin() + static_cast<std::ptrdiff_t>(pos.lineIndex));
    OpExecResult res;
    res.changed = true;
    return res;
}

OpExecResult execInsertScriptLine(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const bool hasAnchor = op.contains("anchorLineId");
    const bool hasPlacement = op.contains("placement");
    const bool hasSection = op.contains("sectionId");
    const bool hasIndex = op.contains("index");

    if (hasAnchor) {
        if (!hasPlacement || hasSection || hasIndex) {
            return makeOpError("invalid_argument", "insertScriptLine with anchorLineId requires placement and forbids sectionId/index");
        }
    } else if (!hasSection || !hasIndex || hasPlacement) {
        return makeOpError("invalid_argument", "insertScriptLine requires either (anchorLineId + placement) or (sectionId + index)");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    OpExecResult res;

    std::string lineId;
    const auto lidIt = op.find("lineId");
    if (lidIt != op.end()) {
        if (!lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "insertScriptLine.lineId must be a non-empty string");
        }
        lineId = lidIt->get<std::string>();
    } else {
        lineId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["line"] = lineId;
    }
    if (findLinePosition(inner, lineId).found) {
        return makeOpError("duplicate_id", "Script line id already exists: " + lineId);
    }

    std::size_t targetSection = 0;
    std::size_t insertAt = 0;
    if (hasAnchor) {
        const auto& anchorVal = op.at("anchorLineId");
        const auto& placementVal = op.at("placement");
        if (!anchorVal.is_string() || trimCopy(anchorVal.get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "insertScriptLine.anchorLineId must be a non-empty string");
        }
        if (!placementVal.is_string() ||
            (placementVal.get<std::string>() != "above" && placementVal.get<std::string>() != "below")) {
            return makeOpError("invalid_argument", "insertScriptLine.placement must be 'above' or 'below'");
        }
        const auto resolvedAnchor = resolveIdDetailed(anchorVal.get<std::string>(), collectLineIds(inner));
        if (resolvedAnchor.status != ResolveStatus::Found) {
            return makeResolveError(resolvedAnchor.status, "Anchor script line");
        }
        const auto pos = findLinePosition(inner, resolvedAnchor.id);
        if (!pos.found) {
            return makeOpError("not_found", "Anchor script line not found");
        }
        targetSection = pos.sectionIndex;
        insertAt = (placementVal.get<std::string>() == "above") ? pos.lineIndex : (pos.lineIndex + 1U);
    } else {
        const auto& secVal = op.at("sectionId");
        const auto& idxVal = op.at("index");
        if (!secVal.is_string() || trimCopy(secVal.get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "insertScriptLine.sectionId must be a non-empty string");
        }
        std::int64_t idx = 0;
        if (!isNonNegativeInt(idxVal, idx) || idx > std::numeric_limits<int>::max()) {
            return makeOpError("invalid_argument", "insertScriptLine.index must be a non-negative integer");
        }
        const auto resolvedSec = resolveIdDetailed(secVal.get<std::string>(), collectSectionIds(inner));
        if (resolvedSec.status != ResolveStatus::Found) {
            return makeResolveError(resolvedSec.status, "Script section");
        }
        const auto secIdx = findSectionIndex(inner, resolvedSec.id);
        if (!secIdx.has_value()) {
            return makeOpError("not_found", "Script section not found");
        }
        targetSection = *secIdx;
        const std::size_t lineCount = inner["sections"][targetSection]["lines"].size();
        insertAt = std::min<std::size_t>(static_cast<std::size_t>(idx), lineCount);
    }

    Ordered line = Ordered::object();
    line["id"] = lineId;
    line["text"] = "";
    line["takes"] = Ordered::array();
    const auto spIt = op.find("speakerId");
    if (spIt != op.end()) {
        if (spIt->is_string()) {
            if (trimCopy(spIt->get<std::string>()).empty()) {
                return makeOpError("invalid_argument", "insertScriptLine.speakerId must be non-empty string or null");
            }
            const auto spRes = resolveIdDetailed(spIt->get<std::string>(), collectSpeakerIds(inner));
            if (spRes.status != ResolveStatus::Found) {
                return makeResolveError(spRes.status, "Script speaker");
            }
            line["speakerId"] = spRes.id;
        } else if (spIt->is_null()) {
            line["speakerId"] = nullptr;
        } else {
            return makeOpError("invalid_argument", "insertScriptLine.speakerId must be string or null");
        }
    }

    auto& lines = inner["sections"][targetSection]["lines"];
    lines.insert(lines.begin() + static_cast<std::ptrdiff_t>(insertAt), std::move(line));
    res.changed = true;
    return res;
}

OpExecResult execDuplicateScriptLine(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto lidIt = op.find("lineId");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "duplicateScriptLine.lineId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }

    OpExecResult res;
    std::string newLineId;
    const auto newIdIt = op.find("newLineId");
    if (newIdIt != op.end()) {
        if (!newIdIt->is_string() || trimCopy(newIdIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "duplicateScriptLine.newLineId must be a non-empty string");
        }
        newLineId = newIdIt->get<std::string>();
    } else {
        newLineId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["line"] = newLineId;
    }
    if (findLinePosition(inner, newLineId).found) {
        return makeOpError("duplicate_id", "Script line id already exists: " + newLineId);
    }

    auto& lines = inner["sections"][pos.sectionIndex]["lines"];
    const Ordered source = lines[pos.lineIndex];
    Ordered copy = makeContinuedLine(
        source,
        newLineId,
        getStringOr(source, "text"),
        {"direction", "pauseAfterMs", "targetDurationMs", "voiceOverride"});
    lines.insert(lines.begin() + static_cast<std::ptrdiff_t>(pos.lineIndex + 1U), std::move(copy));
    res.changed = true;
    return res;
}

OpExecResult execSplitScriptLine(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto lidIt = op.find("lineId");
    const auto beforeIt = op.find("before");
    const auto afterIt = op.find("after");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "splitScriptLine.lineId must be a non-empty string");
    }
    if (beforeIt == op.end() || !beforeIt->is_string() || afterIt == op.end() || !afterIt->is_string()) {
        return makeOpError("invalid_argument", "splitScriptLine.before and after must be strings");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }

    OpExecResult res;
    std::string newLineId;
    const auto newIdIt = op.find("newLineId");
    if (newIdIt != op.end()) {
        if (!newIdIt->is_string() || trimCopy(newIdIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "splitScriptLine.newLineId must be a non-empty string");
        }
        newLineId = newIdIt->get<std::string>();
    } else {
        newLineId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["line"] = newLineId;
    }
    if (findLinePosition(inner, newLineId).found) {
        return makeOpError("duplicate_id", "Script line id already exists: " + newLineId);
    }

    auto& lines = inner["sections"][pos.sectionIndex]["lines"];
    Ordered head = lines[pos.lineIndex];
    Ordered tail = makeContinuedLine(
        head,
        newLineId,
        afterIt->get<std::string>(),
        {"direction", "pauseAfterMs", "voiceOverride"});
    head["text"] = *beforeIt;
    head.erase("pauseAfterMs");
    lines[pos.lineIndex] = std::move(head);
    lines.insert(lines.begin() + static_cast<std::ptrdiff_t>(pos.lineIndex + 1U), std::move(tail));
    res.changed = true;
    return res;
}

OpExecResult execMoveScriptLineImpl(
    Ordered& doc,
    bool wrapped,
    const std::string& rawLineId,
    const std::string& rawTargetSectionId,
    const std::optional<std::string>& rawBeforeLineId) {
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto lineIds = collectLineIds(inner);
    const auto resolvedLine = resolveIdDetailed(rawLineId, lineIds);
    if (resolvedLine.status != ResolveStatus::Found) {
        return makeResolveError(resolvedLine.status, "Script line");
    }
    const auto resolvedSec = resolveIdDetailed(rawTargetSectionId, collectSectionIds(inner));
    if (resolvedSec.status != ResolveStatus::Found) {
        return makeResolveError(resolvedSec.status, "Target script section");
    }
    std::string beforeId;
    if (rawBeforeLineId.has_value()) {
        const auto resolvedBefore = resolveIdDetailed(*rawBeforeLineId, lineIds);
        if (resolvedBefore.status != ResolveStatus::Found) {
            return makeResolveError(resolvedBefore.status, "Target beforeLineId");
        }
        beforeId = resolvedBefore.id;
    }
    OpExecResult res;
    if (!beforeId.empty() && resolvedLine.id == beforeId) {
        res.changed = false;
        return res;
    }
    const auto from = findLinePosition(inner, resolvedLine.id);
    const auto targetSecIdx = findSectionIndex(inner, resolvedSec.id);
    if (!from.found || !targetSecIdx.has_value()) {
        return makeOpError("not_found", "Script line or target section not found");
    }

    if (!beforeId.empty()) {
        const auto& checkTargetLines = inner["sections"][*targetSecIdx]["lines"];
        bool foundBefore = false;
        for (std::size_t j = 0; j < checkTargetLines.size(); ++j) {
            if (getStringOr(checkTargetLines[j], "id") == beforeId) {
                foundBefore = true;
                break;
            }
        }
        if (!foundBefore) {
            return makeOpError("not_found", "Target beforeLineId is not in target section");
        }
    }

    const Ordered beforeSnapshot = inner["sections"];
    auto& fromLines = inner["sections"][from.sectionIndex]["lines"];
    Ordered moved = fromLines[from.lineIndex];
    fromLines.erase(fromLines.begin() + static_cast<std::ptrdiff_t>(from.lineIndex));

    auto& targetLines = inner["sections"][*targetSecIdx]["lines"];
    std::size_t insertAt = targetLines.size();
    if (!beforeId.empty()) {
        for (std::size_t j = 0; j < targetLines.size(); ++j) {
            if (getStringOr(targetLines[j], "id") == beforeId) {
                insertAt = j;
                break;
            }
        }
    }
    targetLines.insert(targetLines.begin() + static_cast<std::ptrdiff_t>(insertAt), std::move(moved));
    res.changed = (inner["sections"] != beforeSnapshot);
    return res;
}

OpExecResult execMoveScriptLine(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    const auto targetIt = op.find("targetSectionId");
    const auto beforeIt = op.find("beforeLineId");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "moveScriptLine.lineId must be a non-empty string");
    }
    if (targetIt == op.end() || !targetIt->is_string() || trimCopy(targetIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "moveScriptLine.targetSectionId must be a non-empty string");
    }
    if (beforeIt == op.end() || (!beforeIt->is_null() && (!beforeIt->is_string() || trimCopy(beforeIt->get<std::string>()).empty()))) {
        return makeOpError("invalid_argument", "moveScriptLine.beforeLineId must be a non-empty string or null");
    }
    std::optional<std::string> beforeOpt;
    if (beforeIt->is_string()) {
        beforeOpt = beforeIt->get<std::string>();
    }
    return execMoveScriptLineImpl(doc, wrapped, lidIt->get<std::string>(), targetIt->get<std::string>(), beforeOpt);
}

OpExecResult execStepScriptLine(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    const auto deltaIt = op.find("delta");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "stepScriptLine.lineId must be a non-empty string");
    }
    std::int64_t delta = 0;
    if (deltaIt == op.end() || !isSignedInt(*deltaIt, delta) || (delta != -1 && delta != 1)) {
        return makeOpError("invalid_argument", "stepScriptLine.delta must be -1 or 1");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto at = findLinePosition(inner, resolved.id);
    if (!at.found) {
        return makeOpError("not_found", "Script line not found");
    }
    const auto& sections = inner["sections"];
    const auto& lines = sections[at.sectionIndex]["lines"];
    auto secIdAt = [&](std::size_t idx) { return getStringOr(sections[idx], "id"); };
    auto lineIdAt = [](const Ordered& list, std::size_t idx) { return getStringOr(list[idx], "id"); };

    if (delta < 0) {
        if (at.lineIndex > 0U) {
            return execMoveScriptLineImpl(doc, wrapped, resolved.id, secIdAt(at.sectionIndex), lineIdAt(lines, at.lineIndex - 1U));
        }
        if (at.sectionIndex == 0U) {
            OpExecResult noop;
            noop.changed = false;
            return noop;
        }
        return execMoveScriptLineImpl(doc, wrapped, resolved.id, secIdAt(at.sectionIndex - 1U), std::nullopt);
    }

    if (at.lineIndex + 2U < lines.size()) {
        return execMoveScriptLineImpl(doc, wrapped, resolved.id, secIdAt(at.sectionIndex), lineIdAt(lines, at.lineIndex + 2U));
    }
    if (at.lineIndex + 1U < lines.size()) {
        return execMoveScriptLineImpl(doc, wrapped, resolved.id, secIdAt(at.sectionIndex), std::nullopt);
    }
    if (at.sectionIndex + 1U >= sections.size()) {
        OpExecResult noop;
        noop.changed = false;
        return noop;
    }
    const auto& nextLines = sections[at.sectionIndex + 1U]["lines"];
    std::optional<std::string> nextFirst;
    if (!nextLines.empty()) {
        nextFirst = lineIdAt(nextLines, 0U);
    }
    return execMoveScriptLineImpl(doc, wrapped, resolved.id, secIdAt(at.sectionIndex + 1U), nextFirst);
}

OpExecResult execReorderScriptLines(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto secIt = op.find("sectionId");
    const auto orderIt = op.find("orderedLineIds");
    if (secIt == op.end() || !secIt->is_string() || trimCopy(secIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "reorderScriptLines.sectionId must be a non-empty string");
    }
    if (orderIt == op.end() || !orderIt->is_array()) {
        return makeOpError("invalid_argument", "reorderScriptLines.orderedLineIds must be an array");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolvedSec = resolveIdDetailed(secIt->get<std::string>(), collectSectionIds(inner));
    if (resolvedSec.status != ResolveStatus::Found) {
        return makeResolveError(resolvedSec.status, "Script section");
    }
    const auto secIdx = findSectionIndex(inner, resolvedSec.id);
    if (!secIdx.has_value()) {
        return makeOpError("not_found", "Script section not found");
    }

    auto& lines = inner["sections"][*secIdx]["lines"];
    std::vector<std::string> sectionLineIds;
    std::unordered_map<std::string, Ordered> byId;
    for (const auto& line : lines) {
        const std::string id = getStringOr(line, "id");
        sectionLineIds.push_back(id);
        byId.emplace(id, line);
    }

    Ordered reordered = Ordered::array();
    std::unordered_set<std::string> placed;
    for (const auto& idVal : *orderIt) {
        if (!idVal.is_string() || trimCopy(idVal.get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "reorderScriptLines.orderedLineIds entries must be non-empty strings");
        }
        const auto resolvedLine = resolveIdDetailed(idVal.get<std::string>(), sectionLineIds);
        if (resolvedLine.status == ResolveStatus::Ambiguous) {
            return makeResolveError(resolvedLine.status, "Script line");
        }
        if (resolvedLine.status == ResolveStatus::Found && placed.insert(resolvedLine.id).second) {
            reordered.push_back(byId.at(resolvedLine.id));
        }
    }
    for (const auto& id : sectionLineIds) {
        if (placed.find(id) == placed.end()) {
            reordered.push_back(byId.at(id));
        }
    }
    OpExecResult res;
    if (reordered == lines) {
        res.changed = false;
        return res;
    }
    lines = std::move(reordered);
    res.changed = true;
    return res;
}

OpExecResult execAddScriptSection(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    Ordered& inner = innerDocRef(doc, wrapped);
    OpExecResult res;

    std::string sectionId;
    const auto sidIt = op.find("sectionId");
    if (sidIt != op.end()) {
        if (!sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "addScriptSection.sectionId must be a non-empty string");
        }
        sectionId = sidIt->get<std::string>();
    } else {
        sectionId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["section"] = sectionId;
    }
    if (findSectionIndex(inner, sectionId).has_value()) {
        return makeOpError("duplicate_id", "Script section id already exists: " + sectionId);
    }

    Ordered linesArr = Ordered::array();
    const auto linesIt = op.find("lines");
    const auto lineIdIt = op.find("lineId");
    if (linesIt != op.end()) {
        if (!linesIt->is_array()) {
            return makeOpError("invalid_argument", "addScriptSection.lines must be an array");
        }
        std::unordered_set<std::string> addedIds;
        for (const auto& line : *linesIt) {
            if (!line.is_object()) {
                return makeOpError("invalid_argument", "addScriptSection.lines entries must be objects");
            }
            const std::string lid = getStringOr(line, "id");
            if (trimCopy(lid).empty() || !addedIds.insert(lid).second || findLinePosition(inner, lid).found) {
                return makeOpError("duplicate_id", "Invalid or duplicate script line id in addScriptSection.lines");
            }
            std::string takesErr;
            if (!validateLineTakes(line, takesErr)) {
                return makeOpError("invalid_argument", std::move(takesErr));
            }
            linesArr.push_back(line);
        }
    } else if (lineIdIt != op.end()) {
        if (!lineIdIt->is_string() || trimCopy(lineIdIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "addScriptSection.lineId must be a non-empty string");
        }
        const std::string lid = lineIdIt->get<std::string>();
        if (findLinePosition(inner, lid).found) {
            return makeOpError("duplicate_id", "Script line id already exists: " + lid);
        }
        Ordered line = Ordered::object();
        line["id"] = lid;
        line["text"] = "";
        line["takes"] = Ordered::array();
        linesArr.push_back(std::move(line));
    }

    Ordered section = Ordered::object();
    section["id"] = sectionId;
    const auto titleIt = op.find("title");
    if (titleIt != op.end()) {
        if (!titleIt->is_string()) {
            return makeOpError("invalid_argument", "addScriptSection.title must be a string");
        }
        if (!titleIt->get<std::string>().empty()) {
            section["title"] = *titleIt;
        }
    }
    section["lines"] = std::move(linesArr);

    auto& sections = inner["sections"];
    std::size_t insertAt = sections.size();
    const auto afterIt = op.find("afterSectionId");
    if (afterIt != op.end()) {
        if (!afterIt->is_string() || trimCopy(afterIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "addScriptSection.afterSectionId must be a non-empty string");
        }
        const auto resolvedAfter = resolveIdDetailed(afterIt->get<std::string>(), collectSectionIds(inner));
        if (resolvedAfter.status != ResolveStatus::Found) {
            return makeResolveError(resolvedAfter.status, "Target afterSectionId");
        }
        const auto afterIdx = findSectionIndex(inner, resolvedAfter.id);
        if (!afterIdx.has_value()) {
            return makeOpError("not_found", "Target afterSectionId not found");
        }
        insertAt = *afterIdx + 1U;
    }
    sections.insert(sections.begin() + static_cast<std::ptrdiff_t>(insertAt), std::move(section));
    res.changed = true;
    return res;
}

OpExecResult execSetScriptSectionTitle(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("sectionId");
    const auto titleIt = op.find("title");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setScriptSectionTitle.sectionId must be a non-empty string");
    }
    if (titleIt == op.end() || !titleIt->is_string()) {
        return makeOpError("invalid_argument", "setScriptSectionTitle.title must be a string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectSectionIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script section");
    }
    const auto idx = findSectionIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Script section not found");
    }
    auto& sec = inner["sections"][*idx];
    OpExecResult res;
    if (sec.contains("title") && sec["title"] == *titleIt) {
        res.changed = false;
        return res;
    }
    sec["title"] = *titleIt;
    res.changed = true;
    return res;
}

OpExecResult execPatchScriptSection(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("sectionId");
    const auto patchIt = op.find("patch");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "patchScriptSection.sectionId must be a non-empty string");
    }
    if (patchIt == op.end() || !patchIt->is_object()) {
        return makeOpError("invalid_argument", "patchScriptSection.patch must be an object");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectSectionIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script section");
    }
    const auto idx = findSectionIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Script section not found");
    }
    auto& sec = inner["sections"][*idx];
    const Ordered before = sec;
    for (const auto& [k, v] : patchIt->items()) {
        if (k == "id" || k == "lines") {
            return makeOpError("invalid_argument", "patchScriptSection.patch cannot overwrite " + k);
        }
        if (k == "title") {
            if (v.is_null()) {
                sec.erase("title");
            } else if (v.is_string()) {
                sec["title"] = v;
            } else {
                return makeOpError("invalid_argument", "patchScriptSection.patch.title must be string or null");
            }
        } else {
            if (v.is_null()) {
                sec.erase(k);
            } else {
                sec[k] = v;
            }
        }
    }
    OpExecResult res;
    res.changed = (sec != before);
    return res;
}

OpExecResult execSetScriptSectionLines(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("sectionId");
    const auto linesIt = op.find("lines");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setScriptSectionLines.sectionId must be a non-empty string");
    }
    if (linesIt == op.end() || !linesIt->is_array()) {
        return makeOpError("invalid_argument", "setScriptSectionLines.lines must be an array");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectSectionIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script section");
    }
    const auto idx = findSectionIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Script section not found");
    }

    std::unordered_set<std::string> otherLineIds;
    const auto& sections = inner["sections"];
    for (std::size_t i = 0; i < sections.size(); ++i) {
        if (i == *idx) {
            continue;
        }
        for (const auto& line : sections[i]["lines"]) {
            otherLineIds.insert(getStringOr(line, "id"));
        }
    }

    std::unordered_set<std::string> newIds;
    for (const auto& line : *linesIt) {
        if (!line.is_object()) {
            return makeOpError("invalid_argument", "setScriptSectionLines.lines entries must be objects");
        }
        const std::string lid = getStringOr(line, "id");
        if (trimCopy(lid).empty() || !newIds.insert(lid).second || otherLineIds.find(lid) != otherLineIds.end()) {
            return makeOpError("duplicate_id", "Invalid or duplicate script line id in setScriptSectionLines");
        }
        std::string takesErr;
        if (!validateLineTakes(line, takesErr)) {
            return makeOpError("invalid_argument", std::move(takesErr));
        }
    }

    OpExecResult res;
    auto& targetLines = inner["sections"][*idx]["lines"];
    if (targetLines == *linesIt) {
        res.changed = false;
        return res;
    }
    targetLines = *linesIt;
    res.changed = true;
    return res;
}

OpExecResult execRemoveScriptSection(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("sectionId");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeScriptSection.sectionId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectSectionIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script section");
    }
    const auto idx = findSectionIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Script section not found");
    }
    auto& sections = inner["sections"];
    sections.erase(sections.begin() + static_cast<std::ptrdiff_t>(*idx));
    OpExecResult res;
    res.changed = true;
    return res;
}

OpExecResult execAddScriptSpeaker(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto nameIt = op.find("name");
    if (nameIt == op.end() || !nameIt->is_string()) {
        return makeOpError("invalid_argument", "addScriptSpeaker.name must be a string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    if (!inner.contains("cast") || !inner["cast"].is_array()) {
        inner["cast"] = Ordered::array();
    }
    OpExecResult res;

    std::string speakerId;
    const auto spIdIt = op.find("speakerId");
    if (spIdIt != op.end()) {
        if (!spIdIt->is_string() || trimCopy(spIdIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "addScriptSpeaker.speakerId must be a non-empty string");
        }
        speakerId = spIdIt->get<std::string>();
    } else {
        speakerId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["speaker"] = speakerId;
    }
    if (findSpeakerIndex(inner, speakerId).has_value()) {
        return makeOpError("duplicate_id", "Script speaker id already exists: " + speakerId);
    }

    const auto voiceIt = op.find("voice");
    if (voiceIt != op.end() && !validateVoiceBinding(*voiceIt)) {
        return makeOpError("invalid_argument", "addScriptSpeaker.voice is invalid");
    }
    const auto colorIt = op.find("color");
    if (colorIt != op.end() && !colorIt->is_string()) {
        return makeOpError("invalid_argument", "addScriptSpeaker.color must be a string");
    }
    const auto entityIt = op.find("entityId");
    if (entityIt != op.end() && !entityIt->is_null() && !entityIt->is_string()) {
        return makeOpError("invalid_argument", "addScriptSpeaker.entityId must be string or null");
    }

    std::optional<LinePosition> targetLinePos;
    const auto lineIdIt = op.find("lineId");
    if (lineIdIt != op.end()) {
        if (!lineIdIt->is_string() || trimCopy(lineIdIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "addScriptSpeaker.lineId must be a non-empty string");
        }
        const auto resolvedLine = resolveIdDetailed(lineIdIt->get<std::string>(), collectLineIds(inner));
        if (resolvedLine.status != ResolveStatus::Found) {
            return makeResolveError(resolvedLine.status, "Script line");
        }
        const auto pos = findLinePosition(inner, resolvedLine.id);
        if (!pos.found) {
            return makeOpError("not_found", "Script line not found");
        }
        targetLinePos = pos;
    }

    auto& cast = inner["cast"];
    const std::string trimmedName = trimCopy(nameIt->get<std::string>());
    Ordered speaker = Ordered::object();
    speaker["id"] = speakerId;
    speaker["name"] = trimmedName.empty()
                          ? ("Speaker " + std::to_string(cast.size() + 1U))
                          : trimmedName;
    if (colorIt != op.end()) {
        speaker["color"] = *colorIt;
    }
    speaker["voice"] = (voiceIt != op.end()) ? *voiceIt : Ordered(nullptr);
    if (entityIt != op.end()) {
        speaker["entityId"] = *entityIt;
    }
    cast.push_back(std::move(speaker));

    if (targetLinePos.has_value()) {
        inner["sections"][targetLinePos->sectionIndex]["lines"][targetLinePos->lineIndex]["speakerId"] = speakerId;
    }

    res.changed = true;
    return res;
}

OpExecResult execUpdateScriptSpeaker(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto spIdIt = op.find("speakerId");
    const auto patchIt = op.find("patch");
    if (spIdIt == op.end() || !spIdIt->is_string() || trimCopy(spIdIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "updateScriptSpeaker.speakerId must be a non-empty string");
    }
    if (patchIt == op.end() || !patchIt->is_object()) {
        return makeOpError("invalid_argument", "updateScriptSpeaker.patch must be an object");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(spIdIt->get<std::string>(), collectSpeakerIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script speaker");
    }
    const auto idx = findSpeakerIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Script speaker not found");
    }

    for (const auto& [k, v] : patchIt->items()) {
        if (k == "name") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "updateScriptSpeaker.patch.name must be a string");
            }
        } else if (k == "color") {
            if (!v.is_null() && !v.is_string()) {
                return makeOpError("invalid_argument", "updateScriptSpeaker.patch.color must be string or null");
            }
        } else if (k == "voice") {
            if (!validateVoiceBinding(v)) {
                return makeOpError("invalid_argument", "updateScriptSpeaker.patch.voice is invalid");
            }
        } else if (k == "entityId") {
            if (!v.is_null() && (!v.is_string() || trimCopy(v.get<std::string>()).empty() ||
                                 isLowerHexOfLength(v.get<std::string>(), 12U))) {
                return makeOpError("invalid_argument", "updateScriptSpeaker.patch.entityId must be a full id or null");
            }
        } else {
            return makeOpError("invalid_argument", "Unsupported updateScriptSpeaker field: " + k);
        }
    }

    auto& speaker = inner["cast"][*idx];
    const Ordered before = speaker;
    for (const auto& [k, v] : patchIt->items()) {
        if (k == "color" && v.is_null()) {
            speaker.erase("color");
        } else {
            speaker[k] = v;
        }
    }
    OpExecResult res;
    res.changed = (speaker != before);
    return res;
}

OpExecResult execRemoveScriptSpeaker(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto spIdIt = op.find("speakerId");
    if (spIdIt == op.end() || !spIdIt->is_string() || trimCopy(spIdIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeScriptSpeaker.speakerId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(spIdIt->get<std::string>(), collectSpeakerIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script speaker");
    }
    const auto idx = findSpeakerIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Script speaker not found");
    }
    auto& cast = inner["cast"];
    cast.erase(cast.begin() + static_cast<std::ptrdiff_t>(*idx));

    auto& sections = inner["sections"];
    for (auto& sec : sections) {
        auto& lines = sec["lines"];
        for (auto& line : lines) {
            if (getStringOr(line, "speakerId") == resolved.id) {
                line["speakerId"] = nullptr;
            }
        }
    }
    OpExecResult res;
    res.changed = true;
    return res;
}

OpExecResult execAppendScriptTake(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    const auto takeIt = op.find("take");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "appendScriptTake.lineId must be a non-empty string");
    }
    if (takeIt == op.end() || !takeIt->is_object()) {
        return makeOpError("invalid_argument", "appendScriptTake.take must be an object with a non-empty id");
    }
    const auto takeIdIt = takeIt->find("id");
    if (takeIdIt == takeIt->end() || !takeIdIt->is_string() || trimCopy(takeIdIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "appendScriptTake.take must be an object with a non-empty id");
    }
    const std::string takeId = takeIdIt->get<std::string>();

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }
    auto& line = inner["sections"][pos.sectionIndex]["lines"][pos.lineIndex];
    if (!line.contains("takes") || !line["takes"].is_array()) {
        line["takes"] = Ordered::array();
    }
    for (const auto& existingTake : line["takes"]) {
        if (getStringOr(existingTake, "id") == takeId) {
            return makeOpError("duplicate_id", "Script take id already exists: " + takeId);
        }
    }
    line["takes"].push_back(*takeIt);
    line["currentTakeId"] = takeId;
    OpExecResult res;
    res.changed = true;
    return res;
}

OpExecResult execSetScriptCurrentTake(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    const auto tidIt = op.find("takeId");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setScriptCurrentTake.lineId must be a non-empty string");
    }
    if (tidIt == op.end() || (!tidIt->is_null() && (!tidIt->is_string() || trimCopy(tidIt->get<std::string>()).empty()))) {
        return makeOpError("invalid_argument", "setScriptCurrentTake.takeId must be a non-empty string or null");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }
    auto& line = inner["sections"][pos.sectionIndex]["lines"][pos.lineIndex];
    Ordered nextTakeVal = Ordered(nullptr);
    if (tidIt->is_string()) {
        const auto takeRes = resolveIdDetailed(tidIt->get<std::string>(), collectTakeIds(line));
        if (takeRes.status != ResolveStatus::Found) {
            return makeResolveError(takeRes.status, "Script take");
        }
        nextTakeVal = Ordered(takeRes.id);
    }
    OpExecResult res;
    if (line.contains("currentTakeId") && line["currentTakeId"] == nextTakeVal) {
        res.changed = false;
        return res;
    }
    line["currentTakeId"] = std::move(nextTakeVal);
    res.changed = true;
    return res;
}

OpExecResult execToggleScriptTakeFavorite(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    const auto tidIt = op.find("takeId");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "toggleScriptTakeFavorite.lineId must be a non-empty string");
    }
    if (tidIt == op.end() || !tidIt->is_string() || trimCopy(tidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "toggleScriptTakeFavorite.takeId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }
    auto& line = inner["sections"][pos.sectionIndex]["lines"][pos.lineIndex];
    if (!line.contains("takes") || !line["takes"].is_array()) {
        return makeOpError("not_found", "Script take not found");
    }
    const auto takeRes = resolveIdDetailed(tidIt->get<std::string>(), collectTakeIds(line));
    if (takeRes.status != ResolveStatus::Found) {
        return makeResolveError(takeRes.status, "Script take");
    }
    for (auto& take : line["takes"]) {
        if (getStringOr(take, "id") == takeRes.id) {
            const bool cur = take.contains("favorite") && take["favorite"].is_boolean() && take["favorite"].get<bool>();
            take["favorite"] = !cur;
            OpExecResult res;
            res.changed = true;
            return res;
        }
    }
    return makeOpError("not_found", "Script take not found");
}

OpExecResult execRemoveScriptTake(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto lidIt = op.find("lineId");
    const auto tidIt = op.find("takeId");
    if (lidIt == op.end() || !lidIt->is_string() || trimCopy(lidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeScriptTake.lineId must be a non-empty string");
    }
    if (tidIt == op.end() || !tidIt->is_string() || trimCopy(tidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeScriptTake.takeId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(lidIt->get<std::string>(), collectLineIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Script line");
    }
    const auto pos = findLinePosition(inner, resolved.id);
    if (!pos.found) {
        return makeOpError("not_found", "Script line not found");
    }
    auto& line = inner["sections"][pos.sectionIndex]["lines"][pos.lineIndex];
    if (!line.contains("takes") || !line["takes"].is_array()) {
        return makeOpError("not_found", "Script take not found");
    }
    const auto takeRes = resolveIdDetailed(tidIt->get<std::string>(), collectTakeIds(line));
    if (takeRes.status != ResolveStatus::Found) {
        return makeResolveError(takeRes.status, "Script take");
    }
    auto& takes = line["takes"];
    std::optional<std::size_t> removeIdx;
    for (std::size_t i = 0; i < takes.size(); ++i) {
        if (getStringOr(takes[i], "id") == takeRes.id) {
            removeIdx = i;
            break;
        }
    }
    if (!removeIdx.has_value()) {
        return makeOpError("not_found", "Script take not found");
    }
    takes.erase(takes.begin() + static_cast<std::ptrdiff_t>(*removeIdx));
    if (getStringOr(line, "currentTakeId") == takeRes.id) {
        if (takes.empty()) {
            line["currentTakeId"] = nullptr;
        } else {
            line["currentTakeId"] = getStringOr(takes[takes.size() - 1U], "id");
        }
    }
    OpExecResult res;
    res.changed = true;
    return res;
}

OpExecResult execSetScriptMeta(Ordered& doc, bool wrapped, const Ordered& op) {
    // Validate all fields before mutating, and never retain an inner reference
    // across structural edits to `doc` (ASTRA-DOC-CPP-1).
    for (const auto& [k, v] : op.items()) {
        if (k == "op") {
            continue;
        }
        if (k == "name") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "setScriptMeta.name must be a string");
            }
        } else if (k == "timelineId" || k == "storyboardId") {
            if (!v.is_null() && !v.is_string()) {
                return makeOpError("invalid_argument", "setScriptMeta." + k + " must be string or null");
            }
        } else if (k == "templateId") {
            if (!v.is_null() && !v.is_string()) {
                return makeOpError("invalid_argument", "setScriptMeta.templateId must be string or null");
            }
        } else if (k == "creative_context") {
            if (!v.is_null() && !v.is_object()) {
                return makeOpError("invalid_argument", "setScriptMeta.creative_context must be object or null");
            }
        } else {
            return makeOpError("invalid_argument", "Unsupported setScriptMeta field: " + k);
        }
    }

    const Ordered before = doc;
    // Pass 1: apply envelope fields directly on `doc`.
    for (const auto& [k, v] : op.items()) {
        if (k == "name" || k == "timelineId" || k == "storyboardId") {
            doc[k] = v;
        }
    }
    // Pass 2: reacquire inner reference after all envelope insertions complete.
    Ordered& inner = innerDocRef(doc, wrapped);
    for (const auto& [k, v] : op.items()) {
        if (k == "templateId") {
            inner["templateId"] = v;
        } else if (k == "creative_context") {
            if (v.is_null()) {
                inner.erase("creative_context");
            } else {
                inner["creative_context"] = v;
            }
        }
    }
    OpExecResult res;
    res.changed = (doc != before);
    return res;
}

OpExecResult execSetScriptSetup(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto patchIt = op.find("patch");
    if (patchIt == op.end()) {
        return makeOpError("invalid_argument", "setScriptSetup requires patch");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const Ordered before = inner;
    if (patchIt->is_null()) {
        inner.erase("setup");
        OpExecResult res;
        res.changed = (inner != before);
        return res;
    }
    if (!patchIt->is_object()) {
        return makeOpError("invalid_argument", "setScriptSetup.patch must be an object or null");
    }

    static const std::unordered_set<std::string_view> kValidStages = {
        "idea", "format", "review", "voices", "done"};
    static const std::unordered_set<std::string_view> kValidPaces = {
        "slow", "normal", "fast"};

    for (const auto& [k, v] : patchIt->items()) {
        if (k == "stage") {
            if (!v.is_string() || kValidStages.find(v.get<std::string>()) == kValidStages.end()) {
                return makeOpError("invalid_argument", "Invalid script setup stage");
            }
        } else if (k == "brief") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "setScriptSetup.patch.brief must be a string");
            }
        } else if (k == "pace") {
            if (!v.is_null() && (!v.is_string() || kValidPaces.find(v.get<std::string>()) == kValidPaces.end())) {
                return makeOpError("invalid_argument", "Invalid script setup pace");
            }
        } else if (k == "length_seconds") {
            if (!v.is_null() && (!isFiniteNumber(v) || v.get<double>() <= 0.0)) {
                return makeOpError("invalid_argument", "setScriptSetup.patch.length_seconds must be positive finite number or null");
            }
        } else if (k == "format" || k == "language") {
            if (!v.is_null() && !v.is_string()) {
                return makeOpError("invalid_argument", "setScriptSetup.patch." + k + " must be string or null");
            }
        } else if (k == "writer_model" || k == "creative_context") {
            if (!v.is_null() && !v.is_object()) {
                return makeOpError("invalid_argument", "setScriptSetup.patch." + k + " must be object or null");
            }
        }
    }

    Ordered setup = Ordered::object();
    if (inner.contains("setup") && inner["setup"].is_object()) {
        setup = inner["setup"];
    } else {
        setup["stage"] = "idea";
        setup["brief"] = "";
    }
    for (const auto& [k, v] : patchIt->items()) {
        if (v.is_null()) {
            setup.erase(k);
        } else {
            setup[k] = v;
        }
    }
    inner["setup"] = std::move(setup);
    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execApplyWrittenScript(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto castIt = op.find("cast");
    const auto sectionsIt = op.find("sections");
    if (castIt == op.end() || !castIt->is_array() || sectionsIt == op.end() || !sectionsIt->is_array()) {
        return makeOpError("invalid_argument", "applyWrittenScript requires cast and sections arrays");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const Ordered before = inner;

    std::unordered_map<std::string, Ordered> heldSpeakers;
    if (inner.contains("cast") && inner["cast"].is_array()) {
        for (const auto& sp : inner["cast"]) {
            heldSpeakers.emplace(getStringOr(sp, "id"), sp);
        }
    }
    std::unordered_map<std::string, Ordered> heldLines;
    if (inner.contains("sections") && inner["sections"].is_array()) {
        for (const auto& sec : inner["sections"]) {
            if (sec.contains("lines") && sec["lines"].is_array()) {
                for (const auto& line : sec["lines"]) {
                    heldLines.emplace(getStringOr(line, "id"), line);
                }
            }
        }
    }

    Ordered nextCast = Ordered::array();
    std::unordered_set<std::string> seenSpeakers;
    for (const auto& sp : *castIt) {
        if (!sp.is_object() || !sp.contains("name") || !sp["name"].is_string()) {
            return makeOpError("invalid_argument", "Invalid written speaker entry");
        }
        const std::string spId = getStringOr(sp, "id");
        if (trimCopy(spId).empty() || !seenSpeakers.insert(spId).second) {
            return makeOpError("invalid_argument", "Written speaker requires a unique non-empty id");
        }
        const auto held = heldSpeakers.find(spId);
        if (held != heldSpeakers.end()) {
            Ordered merged = held->second;
            merged["name"] = sp["name"];
            nextCast.push_back(std::move(merged));
        } else {
            Ordered created = Ordered::object();
            created["id"] = spId;
            created["name"] = sp["name"];
            nextCast.push_back(std::move(created));
        }
    }

    Ordered nextSections = Ordered::array();
    std::unordered_set<std::string> seenSections;
    std::unordered_set<std::string> seenLines;
    for (const auto& sec : *sectionsIt) {
        if (!sec.is_object() || !sec.contains("lines") || !sec["lines"].is_array()) {
            return makeOpError("invalid_argument", "Invalid written section entry");
        }
        const std::string secId = getStringOr(sec, "id");
        if (trimCopy(secId).empty() || !seenSections.insert(secId).second) {
            return makeOpError("invalid_argument", "Written section requires a unique non-empty id");
        }
        Ordered outSec = Ordered::object();
        outSec["id"] = secId;
        if (sec.contains("title") && sec["title"].is_string()) {
            outSec["title"] = sec["title"];
        }
        Ordered outLines = Ordered::array();
        for (const auto& line : sec["lines"]) {
            if (!line.is_object() || !line.contains("text") || !line["text"].is_string()) {
                return makeOpError("invalid_argument", "Invalid written line entry");
            }
            const std::string lid = getStringOr(line, "id");
            if (trimCopy(lid).empty() || !seenLines.insert(lid).second) {
                return makeOpError("invalid_argument", "Written line requires a unique non-empty id");
            }
            const auto spField = line.find("speakerId");
            if (spField == line.end() || (!spField->is_null() && !spField->is_string())) {
                return makeOpError("invalid_argument", "Written line requires speakerId (string or null)");
            }

            Ordered outLine = Ordered::object();
            const auto held = heldLines.find(lid);
            if (held != heldLines.end()) {
                outLine = held->second;
            }
            outLine["id"] = lid;
            outLine["speakerId"] = *spField;
            outLine["text"] = line["text"];
            if (line.contains("direction")) {
                if (!line["direction"].is_string()) {
                    return makeOpError("invalid_argument", "Written line direction must be string");
                }
                outLine["direction"] = line["direction"];
            } else {
                outLine.erase("direction");
            }
            if (line.contains("targetDurationMs")) {
                if (!isFiniteNumber(line["targetDurationMs"]) || line["targetDurationMs"].get<double>() < 0.0) {
                    return makeOpError("invalid_argument", "Written line targetDurationMs must be non-negative finite number");
                }
                outLine["targetDurationMs"] = line["targetDurationMs"];
            } else {
                outLine.erase("targetDurationMs");
            }
            if (!outLine.contains("takes") || !outLine["takes"].is_array()) {
                outLine["takes"] = Ordered::array();
            }
            if (!outLine.contains("currentTakeId")) {
                outLine["currentTakeId"] = nullptr;
            }
            outLines.push_back(std::move(outLine));
        }
        outSec["lines"] = std::move(outLines);
        nextSections.push_back(std::move(outSec));
    }

    inner["cast"] = std::move(nextCast);
    inner["sections"] = std::move(nextSections);
    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execReplaceScript(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto docIt = op.find("document");
    if (docIt == op.end() || !docIt->is_object()) {
        return makeOpError("invalid_argument", "replaceScript.document must be an object");
    }
    Ordered nextInner = *docIt;
    if (!nextInner.contains("sections")) {
        nextInner["sections"] = Ordered::array();
    }
    if (!nextInner.contains("cast")) {
        nextInner["cast"] = Ordered::array();
    }
    std::string errMsg;
    if (!validateScriptInnerDocument(nextInner, errMsg)) {
        return makeOpError("invalid_argument", errMsg);
    }

    const Ordered before = doc;
    if (wrapped) {
        doc["document"] = std::move(nextInner);
    } else {
        doc = std::move(nextInner);
    }
    const auto nameIt = op.find("name");
    if (nameIt != op.end()) {
        if (!nameIt->is_string()) {
            return makeOpError("invalid_argument", "replaceScript.name must be a string");
        }
        doc["name"] = *nameIt;
    }
    const auto tlIt = op.find("timelineId");
    if (tlIt != op.end()) {
        if (!tlIt->is_null() && !tlIt->is_string()) {
            return makeOpError("invalid_argument", "replaceScript.timelineId must be string or null");
        }
        doc["timelineId"] = *tlIt;
    }
    const auto sbIt = op.find("storyboardId");
    if (sbIt != op.end()) {
        if (!sbIt->is_null() && !sbIt->is_string()) {
            return makeOpError("invalid_argument", "replaceScript.storyboardId must be string or null");
        }
        doc["storyboardId"] = *sbIt;
    }

    OpExecResult res;
    res.changed = (doc != before);
    return res;
}

OpExecResult executeSingleOp(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    if (!op.is_object()) {
        return makeOpError("invalid_argument", "Script operation must be a JSON object");
    }
    const std::string opName = getStringOr(op, "op");
    if (opName.empty()) {
        return makeOpError("invalid_argument", "Script operation requires a non-empty op discriminator");
    }
    std::uint64_t mintOrdinal = 0;

    if (opName == "addScriptLine") {
        return execAddScriptLine(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "patchScriptLineText") {
        return execPatchScriptLineText(doc, wrapped, op);
    }
    if (opName == "patchScriptLine") {
        return execPatchScriptLine(doc, wrapped, op);
    }
    if (opName == "removeEmptyScriptLine") {
        return execRemoveEmptyScriptLine(doc, wrapped, op);
    }
    if (opName == "removeScriptLine") {
        return execRemoveScriptLine(doc, wrapped, op);
    }
    if (opName == "insertScriptLine") {
        return execInsertScriptLine(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "duplicateScriptLine") {
        return execDuplicateScriptLine(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "splitScriptLine") {
        return execSplitScriptLine(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "moveScriptLine") {
        return execMoveScriptLine(doc, wrapped, op);
    }
    if (opName == "stepScriptLine") {
        return execStepScriptLine(doc, wrapped, op);
    }
    if (opName == "reorderScriptLines") {
        return execReorderScriptLines(doc, wrapped, op);
    }
    if (opName == "addScriptSection") {
        return execAddScriptSection(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "setScriptSectionTitle") {
        return execSetScriptSectionTitle(doc, wrapped, op);
    }
    if (opName == "patchScriptSection") {
        return execPatchScriptSection(doc, wrapped, op);
    }
    if (opName == "setScriptSectionLines") {
        return execSetScriptSectionLines(doc, wrapped, op);
    }
    if (opName == "removeScriptSection") {
        return execRemoveScriptSection(doc, wrapped, op);
    }
    if (opName == "addScriptSpeaker") {
        return execAddScriptSpeaker(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "updateScriptSpeaker") {
        return execUpdateScriptSpeaker(doc, wrapped, op);
    }
    if (opName == "removeScriptSpeaker") {
        return execRemoveScriptSpeaker(doc, wrapped, op);
    }
    if (opName == "appendScriptTake") {
        return execAppendScriptTake(doc, wrapped, op);
    }
    if (opName == "setScriptCurrentTake") {
        return execSetScriptCurrentTake(doc, wrapped, op);
    }
    if (opName == "toggleScriptTakeFavorite") {
        return execToggleScriptTakeFavorite(doc, wrapped, op);
    }
    if (opName == "removeScriptTake") {
        return execRemoveScriptTake(doc, wrapped, op);
    }
    if (opName == "setScriptMeta") {
        return execSetScriptMeta(doc, wrapped, op);
    }
    if (opName == "setScriptSetup") {
        return execSetScriptSetup(doc, wrapped, op);
    }
    if (opName == "applyWrittenScript") {
        return execApplyWrittenScript(doc, wrapped, op);
    }
    if (opName == "replaceScript") {
        return execReplaceScript(doc, wrapped, op);
    }
    return makeOpError("unsupported_op", "Unsupported script op: " + opName);
}

} // namespace

// ── ScriptDocumentCore public methods ───────────────────────────────────────

ScriptDocumentCore::ScriptDocumentCore()
    : doc_(makeDefaultDocument()), wrapped_(false), revision_(0) {}

Ordered ScriptDocumentCore::makeDefaultDocument() {
    Ordered doc = Ordered::object();
    doc["cast"] = Ordered::array();
    doc["sections"] = Ordered::array();
    return doc;
}

ScriptOpOutcome ScriptDocumentCore::init(std::string_view initialJson, bool includeDocument) {
    ScriptOpOutcome out;
    initPrepared(
        initialJson,
        includeDocument,
        [](const ScriptOpOutcome& staged, void* ctx) {
            *static_cast<ScriptOpOutcome*>(ctx) = staged;
        },
        &out);
    return out;
}

bool ScriptDocumentCore::initPrepared(
    std::string_view initialJson,
    bool includeDocument,
    PrepareOpFn prepare,
    void* ctx) {
    if (initialJson.empty()) {
        Ordered nextDoc = makeDefaultDocument();
        ScriptOpOutcome out;
        out.ok = true;
        out.changed = true;
        out.revision = 0;
        if (includeDocument) {
            out.document = nextDoc;
        }
        out.delta = Ordered::object();
        out.inverseDelta = Ordered::object();
        out.idMap = Ordered::object();
        if (prepare != nullptr) {
            prepare(out, ctx);
        }
        doc_.swap(nextDoc);
        wrapped_ = false;
        revision_ = 0;
        return true;
    }

    Ordered parsed;
    std::string parseErr;
    if (!savejson::parseStrict(initialJson, parsed, parseErr)) {
        const ScriptOpOutcome err = makeOutcomeError("invalid_json", std::move(parseErr), revision_);
        if (prepare != nullptr) {
            prepare(err, ctx);
        }
        return false;
    }
    if (!parsed.is_object()) {
        const ScriptOpOutcome err = makeOutcomeError("invalid_document", "Script initialJson must be a JSON object", revision_);
        if (prepare != nullptr) {
            prepare(err, ctx);
        }
        return false;
    }

    const bool nextWrapped = !(parsed.contains("sections") && parsed["sections"].is_array());
    if (nextWrapped) {
        const auto docIt = parsed.find("document");
        if (docIt == parsed.end() || !docIt->is_object()) {
            const ScriptOpOutcome err = makeOutcomeError("invalid_document", "Wrapped script resource requires a document object", revision_);
            if (prepare != nullptr) {
                prepare(err, ctx);
            }
            return false;
        }
        std::string errMsg;
        if (!validateScriptInnerDocument(*docIt, errMsg)) {
            const ScriptOpOutcome err = makeOutcomeError("invalid_document", std::move(errMsg), revision_);
            if (prepare != nullptr) {
                prepare(err, ctx);
            }
            return false;
        }
    } else {
        std::string errMsg;
        if (!validateScriptInnerDocument(parsed, errMsg)) {
            const ScriptOpOutcome err = makeOutcomeError("invalid_document", std::move(errMsg), revision_);
            if (prepare != nullptr) {
                prepare(err, ctx);
            }
            return false;
        }
    }

    ScriptOpOutcome out;
    out.ok = true;
    out.changed = true;
    out.revision = 0;
    if (includeDocument) {
        out.document = parsed;
    }
    out.delta = Ordered::object();
    out.inverseDelta = Ordered::object();
    out.idMap = Ordered::object();
    if (prepare != nullptr) {
        prepare(out, ctx);
    }

    doc_.swap(parsed);
    wrapped_ = nextWrapped;
    revision_ = 0;
    return true;
}

ScriptOpOutcome ScriptDocumentCore::applyOp(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    bool includeDocument) {
    ScriptOpOutcome out;
    applyOpPrepared(
        opJson,
        idSeed,
        batchOpIndex,
        includeDocument,
        [](const ScriptOpOutcome& staged, void* ctx) {
            *static_cast<ScriptOpOutcome*>(ctx) = staged;
        },
        &out);
    return out;
}

bool ScriptDocumentCore::applyOpPrepared(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    bool includeDocument,
    PrepareOpFn prepare,
    void* ctx) {
    Ordered op;
    std::string parseErr;
    if (!savejson::parseStrict(opJson, op, parseErr)) {
        const ScriptOpOutcome err = makeOutcomeError("invalid_json", std::move(parseErr), revision_);
        if (prepare != nullptr) {
            prepare(err, ctx);
        }
        return false;
    }

    Ordered working = doc_;
    OpExecResult res = executeSingleOp(working, wrapped_, op, idSeed, batchOpIndex);
    if (!res.ok) {
        const ScriptOpOutcome err = makeOutcomeError(std::move(res.error.code), std::move(res.error.message), revision_);
        if (prepare != nullptr) {
            prepare(err, ctx);
        }
        return false;
    }

    Ordered delta = Ordered::object();
    Ordered inverseDelta = Ordered::object();
    std::int64_t nextRevision = revision_;
    if (res.changed) {
        if (!savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
            const ScriptOpOutcome err = makeOutcomeError(
                "invalid_document",
                "Resulting document exceeds maximum JSON nesting depth",
                revision_);
            if (prepare != nullptr) {
                prepare(err, ctx);
            }
            return false;
        }
        if (revision_ == std::numeric_limits<std::int64_t>::max()) {
            const ScriptOpOutcome err = makeOutcomeError("invalid_argument", "Script revision overflow", revision_);
            if (prepare != nullptr) {
                prepare(err, ctx);
            }
            return false;
        }
        delta = computeScriptDelta(doc_, working, wrapped_);
        inverseDelta = computeScriptDelta(working, doc_, wrapped_);
        nextRevision = revision_ + 1;
    }

    ScriptOpOutcome out;
    out.ok = true;
    out.changed = res.changed;
    out.revision = nextRevision;
    if (includeDocument) {
        out.document = res.changed ? working : doc_;
    }
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(res.idMap);

    // Prepare outcome and caller serialization BEFORE committing live state (ASTRA-DOC-CPP-6).
    if (prepare != nullptr) {
        prepare(out, ctx);
    }

    if (res.changed) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    return true;
}

ScriptOpOutcome ScriptDocumentCore::applyBatch(
    std::string_view opsJson,
    std::string_view idSeed,
    bool includeDocument) {
    ScriptOpOutcome out;
    applyBatchPrepared(
        opsJson,
        idSeed,
        includeDocument,
        [](const ScriptOpOutcome& staged, void* ctx) {
            *static_cast<ScriptOpOutcome*>(ctx) = staged;
        },
        &out);
    return out;
}

bool ScriptDocumentCore::applyBatchPrepared(
    std::string_view opsJson,
    std::string_view idSeed,
    bool includeDocument,
    PrepareOpFn prepare,
    void* ctx) {
    Ordered ops;
    std::string parseErr;
    if (!savejson::parseStrict(opsJson, ops, parseErr)) {
        const ScriptOpOutcome err = makeOutcomeError("invalid_json", std::move(parseErr), revision_);
        if (prepare != nullptr) {
            prepare(err, ctx);
        }
        return false;
    }
    if (!ops.is_array()) {
        const ScriptOpOutcome err = makeOutcomeError("invalid_argument", "Script applyBatch requires a JSON array of ops", revision_);
        if (prepare != nullptr) {
            prepare(err, ctx);
        }
        return false;
    }
    if (ops.empty() || ops.size() > kMaxScriptBatchOps) {
        const ScriptOpOutcome err = makeOutcomeError("invalid_argument", "Script applyBatch requires between 1 and 64 ops", revision_);
        if (prepare != nullptr) {
            prepare(err, ctx);
        }
        return false;
    }

    Ordered working = doc_;
    bool anyChanged = false;
    Ordered mergedIdMap = Ordered::object();

    for (std::size_t i = 0; i < ops.size(); ++i) {
        OpExecResult res = executeSingleOp(working, wrapped_, ops[i], idSeed, static_cast<std::uint64_t>(i));
        if (!res.ok) {
            const ScriptOpOutcome err = makeOutcomeError(std::move(res.error.code), std::move(res.error.message), revision_, i);
            if (prepare != nullptr) {
                prepare(err, ctx);
            }
            return false;
        }
        if (res.changed) {
            anyChanged = true;
        }
        if (res.idMap.is_object()) {
            for (const auto& [k, v] : res.idMap.items()) {
                mergedIdMap[k] = v;
                mergedIdMap[std::to_string(i) + "." + k] = v;
            }
        }
    }

    Ordered delta = Ordered::object();
    Ordered inverseDelta = Ordered::object();
    const bool netChanged = anyChanged && (working != doc_);
    std::int64_t nextRevision = revision_;
    if (netChanged) {
        if (!savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
            const ScriptOpOutcome err = makeOutcomeError(
                "invalid_document",
                "Resulting document exceeds maximum JSON nesting depth",
                revision_);
            if (prepare != nullptr) {
                prepare(err, ctx);
            }
            return false;
        }
        if (revision_ == std::numeric_limits<std::int64_t>::max()) {
            const ScriptOpOutcome err = makeOutcomeError("invalid_argument", "Script revision overflow", revision_);
            if (prepare != nullptr) {
                prepare(err, ctx);
            }
            return false;
        }
        delta = computeScriptDelta(doc_, working, wrapped_);
        inverseDelta = computeScriptDelta(working, doc_, wrapped_);
        nextRevision = revision_ + 1;
    }

    ScriptOpOutcome out;
    out.ok = true;
    out.changed = netChanged;
    out.revision = nextRevision;
    if (includeDocument) {
        out.document = netChanged ? working : doc_;
    }
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(mergedIdMap);

    if (prepare != nullptr) {
        prepare(out, ctx);
    }

    if (netChanged) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    return true;
}

ScriptApplyDeltaOutcome ScriptDocumentCore::applyDelta(
    std::string_view deltaJson,
    bool includeDocument) {
    ScriptApplyDeltaOutcome out;
    applyDeltaPrepared(
        deltaJson,
        includeDocument,
        [](const ScriptApplyDeltaOutcome& staged, void* ctx) {
            *static_cast<ScriptApplyDeltaOutcome*>(ctx) = staged;
        },
        &out);
    return out;
}

bool ScriptDocumentCore::applyDeltaPrepared(
    std::string_view deltaJson,
    bool includeDocument,
    PrepareDeltaFn prepare,
    void* ctx) {
    auto failDelta = [&](std::string code, std::string message) -> bool {
        ScriptApplyDeltaOutcome err;
        err.ok = false;
        err.changed = false;
        err.errorCode = std::move(code);
        err.errorMessage = std::move(message);
        err.revision = revision_;
        if (prepare != nullptr) {
            prepare(err, ctx);
        }
        return false;
    };

    Ordered delta;
    std::string parseErr;
    if (!savejson::parseStrict(deltaJson, delta, parseErr)) {
        return failDelta("invalid_json", std::move(parseErr));
    }
    if (!delta.is_object()) {
        return failDelta("invalid_argument", "Script delta must be a JSON object");
    }
    if (delta.empty()) {
        ScriptApplyDeltaOutcome out;
        out.ok = true;
        out.changed = false;
        out.revision = revision_;
        if (includeDocument) {
            out.document = doc_;
        }
        out.inverseDelta = Ordered::object();
        if (prepare != nullptr) {
            prepare(out, ctx);
        }
        return true;
    }
    if (getStringOr(delta, "kind") != "script") {
        return failDelta("invalid_argument", "Script delta requires kind == 'script'");
    }
    // Kind-only delta is an immediate no-op (ASTRA-DOC-CPP-100).
    if (delta.size() == 1U) {
        ScriptApplyDeltaOutcome out;
        out.ok = true;
        out.changed = false;
        out.revision = revision_;
        if (includeDocument) {
            out.document = doc_;
        }
        out.inverseDelta = Ordered::object();
        if (prepare != nullptr) {
            prepare(out, ctx);
        }
        return true;
    }

    Ordered working = doc_;

    // Snapshot existing rows preserving their exact member positions (ASTRA-DOC-CPP-100).
    std::vector<std::string> secOrder;
    std::unordered_map<std::string, Ordered> secById;
    std::unordered_map<std::string, std::vector<std::string>> lineOrderBySec;
    std::vector<std::string> lineOrderDummy;
    std::unordered_map<std::string, Ordered> lineById;
    std::vector<std::string> castOrder;
    std::unordered_map<std::string, Ordered> castById;
    bool hadCast = false;

    {
        const Ordered& origInner = innerDocConstRef(working, wrapped_);
        for (const auto& secVal : origInner.at("sections")) {
            if (!secVal.is_object()) {
                continue;
            }
            const std::string sid = getStringOr(secVal, "id");
            std::vector<std::string> lids;
            const auto linesIt = secVal.find("lines");
            if (linesIt != secVal.end() && linesIt->is_array()) {
                lids.reserve(linesIt->size());
                for (const auto& lineVal : *linesIt) {
                    if (lineVal.is_object()) {
                        const std::string lid = getStringOr(lineVal, "id");
                        lids.push_back(lid);
                        lineOrderDummy.push_back(lid);
                        lineById.insert_or_assign(lid, lineVal);
                    }
                }
            }
            lineOrderBySec.insert_or_assign(sid, std::move(lids));
            secOrder.push_back(sid);
            secById.insert_or_assign(sid, secVal);
        }
        hadCast = origInner.contains("cast");
        if (hadCast && origInner.at("cast").is_array()) {
            for (const auto& spVal : origInner.at("cast")) {
                if (spVal.is_object()) {
                    const std::string spId = getStringOr(spVal, "id");
                    castOrder.push_back(spId);
                    castById.insert_or_assign(spId, spVal);
                }
            }
        }
    }

    std::string errCode;
    std::string errMsg;

    bool nextHasCast = hadCast;
    const auto castIt = delta.find("cast");
    if (castIt != delta.end()) {
        if (!applyCollectionDeltaInPlace(
                castOrder, castById, *castIt, "cast",
                /*forbidLinesField=*/false, /*allowPresent=*/true,
                nullptr, errCode, errMsg)) {
            return failDelta(std::move(errCode), std::move(errMsg));
        }
        const auto presIt = castIt->find("present");
        if (presIt != castIt->end()) {
            if (!presIt->is_boolean()) {
                return failDelta("invalid_argument", "cast.present must be a boolean");
            }
            nextHasCast = presIt->get<bool>();
        }
        if (!nextHasCast && !castById.empty()) {
            return failDelta("invalid_argument", "Script delta cannot have cast rows when cast.present is false");
        }
    }

    std::unordered_set<std::string> removedLineIds;
    const auto linesIt = delta.find("lines");
    if (linesIt != delta.end()) {
        if (!applyCollectionDeltaInPlace(
                lineOrderDummy, lineById, *linesIt, "lines",
                /*forbidLinesField=*/false, /*allowPresent=*/false,
                &removedLineIds, errCode, errMsg)) {
            return failDelta(std::move(errCode), std::move(errMsg));
        }
    }

    std::unordered_set<std::string> removedSectionIds;
    const auto secDeltaIt = delta.find("sections");
    if (secDeltaIt != delta.end()) {
        if (!applyCollectionDeltaInPlace(
                secOrder, secById, *secDeltaIt, "sections",
                /*forbidLinesField=*/true, /*allowPresent=*/false,
                &removedSectionIds, errCode, errMsg)) {
            return failDelta(std::move(errCode), std::move(errMsg));
        }
        for (const auto& removedSid : removedSectionIds) {
            lineOrderBySec.erase(removedSid);
        }
    }

    std::unordered_set<std::string> explicitLineOrderSections;
    const auto lineOrderIt = delta.find("lineOrder");
    if (lineOrderIt != delta.end()) {
        if (!lineOrderIt->is_array()) {
            return failDelta("invalid_argument", "Script delta lineOrder must be an array");
        }
        for (const auto& entry : *lineOrderIt) {
            if (!entry.is_object()) {
                return failDelta("invalid_argument", "Script delta lineOrder entries must be objects");
            }
            const auto sidIt = entry.find("sectionId");
            const auto idsIt = entry.find("ids");
            if (sidIt == entry.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty() ||
                idsIt == entry.end() || !idsIt->is_array()) {
                return failDelta("invalid_argument", "Script delta lineOrder entry requires string sectionId and array ids");
            }
            const std::string sid = sidIt->get<std::string>();
            if (!explicitLineOrderSections.insert(sid).second) {
                return failDelta("invalid_argument", "Duplicate sectionId in lineOrder: " + sid);
            }
            if (secById.find(sid) == secById.end()) {
                return failDelta("invalid_argument", "lineOrder references unknown or removed section: " + sid);
            }
            std::vector<std::string> nextLineIds;
            nextLineIds.reserve(idsIt->size());
            std::unordered_set<std::string> seenInSection;
            for (const auto& lidVal : *idsIt) {
                if (!lidVal.is_string() || trimCopy(lidVal.get<std::string>()).empty()) {
                    return failDelta("invalid_argument", "lineOrder.ids entries must be non-empty strings");
                }
                const std::string lid = lidVal.get<std::string>();
                if (!seenInSection.insert(lid).second) {
                    return failDelta("invalid_argument", "Duplicate line id in lineOrder: " + lid);
                }
                nextLineIds.push_back(lid);
            }
            lineOrderBySec.insert_or_assign(sid, std::move(nextLineIds));
        }
    }

    // For untouched sections, drop lines that were explicitly deleted in lines.removed.
    if (!removedLineIds.empty()) {
        for (const auto& sid : secOrder) {
            if (explicitLineOrderSections.find(sid) != explicitLineOrderSections.end()) {
                continue;
            }
            auto orderIt = lineOrderBySec.find(sid);
            if (orderIt == lineOrderBySec.end()) {
                continue;
            }
            std::vector<std::string> kept;
            kept.reserve(orderIt->second.size());
            for (const auto& lid : orderIt->second) {
                if (removedLineIds.find(lid) == removedLineIds.end()) {
                    kept.push_back(lid);
                }
            }
            orderIt->second = std::move(kept);
        }
    }

    // Validate global line membership: every surviving/inserted line belongs to
    // exactly one surviving section, with no dangling or duplicate references (ASTRA-DOC-CPP-18).
    std::unordered_set<std::string> placedLines;
    placedLines.reserve(lineById.size());
    for (const auto& sid : secOrder) {
        const auto orderIt = lineOrderBySec.find(sid);
        if (orderIt == lineOrderBySec.end()) {
            continue;
        }
        for (const auto& lid : orderIt->second) {
            if (lineById.find(lid) == lineById.end()) {
                return failDelta("invalid_argument", "lineOrder references unknown or removed line: " + lid);
            }
            if (!placedLines.insert(lid).second) {
                return failDelta("invalid_argument", "line appears in more than one place in lineOrder: " + lid);
            }
        }
    }
    if (placedLines.size() != lineById.size()) {
        return failDelta("invalid_argument", "Every script line must belong to exactly one section");
    }

    // Rebuild sections and cast in place without altering member key order (ASTRA-DOC-CPP-100).
    {
        Ordered rebuiltSections = Ordered::array();
        for (const auto& sid : secOrder) {
            Ordered& secObj = secById.at(sid);
            Ordered linesArr = Ordered::array();
            const auto orderIt = lineOrderBySec.find(sid);
            if (orderIt != lineOrderBySec.end()) {
                for (const auto& lid : orderIt->second) {
                    linesArr.push_back(std::move(lineById.at(lid)));
                }
            }
            secObj["lines"] = std::move(linesArr);
            rebuiltSections.push_back(std::move(secObj));
        }

        Ordered& inner = innerDocRef(working, wrapped_);
        inner["sections"] = std::move(rebuiltSections);

        if (nextHasCast) {
            Ordered rebuiltCast = Ordered::array();
            for (const auto& spId : castOrder) {
                rebuiltCast.push_back(std::move(castById.at(spId)));
            }
            inner["cast"] = std::move(rebuiltCast);
        } else {
            inner.erase("cast");
        }
    }

    // Apply metadata in two passes so no inner reference survives structural
    // edits to `working` (ASTRA-DOC-CPP-1).
    const auto metaIt = delta.find("meta");
    if (metaIt != delta.end()) {
        if (!metaIt->is_object()) {
            return failDelta("invalid_argument", "Script delta meta must be an object");
        }
        const auto setIt = metaIt->find("set");
        if (setIt != metaIt->end()) {
            if (!setIt->is_object()) {
                return failDelta("invalid_argument", "Script delta meta.set must be an object");
            }
            for (const auto& [k, v] : setIt->items()) {
                (void)v;
                if (k == "sections" || k == "cast" || (wrapped_ && k == "document")) {
                    return failDelta("invalid_argument", "Script delta meta.set cannot overwrite " + k);
                }
            }
        }
        const auto unsetIt = metaIt->find("unset");
        if (unsetIt != metaIt->end()) {
            if (!unsetIt->is_array()) {
                return failDelta("invalid_argument", "Script delta meta.unset must be an array");
            }
            for (const auto& kVal : *unsetIt) {
                if (!kVal.is_string()) {
                    return failDelta("invalid_argument", "Script delta meta.unset entries must be strings");
                }
                const std::string key = kVal.get<std::string>();
                if (key == "sections" || key == "cast" || (wrapped_ && key == "document")) {
                    return failDelta("invalid_argument", "Script delta meta.unset cannot remove " + key);
                }
            }
        }

        // Pass 1: envelope edits on `working` (wrapped documents only).
        if (wrapped_) {
            if (setIt != metaIt->end()) {
                for (const auto& [k, v] : setIt->items()) {
                    if (isEnvelopeKey(k)) {
                        working[k] = v;
                    }
                }
            }
            if (unsetIt != metaIt->end()) {
                for (const auto& kVal : *unsetIt) {
                    const std::string key = kVal.get<std::string>();
                    if (isEnvelopeKey(key)) {
                        working.erase(key);
                    }
                }
            }
        }

        // Pass 2: reacquire inner reference after all envelope changes complete.
        Ordered& metaInner = innerDocRef(working, wrapped_);
        if (setIt != metaIt->end()) {
            for (const auto& [k, v] : setIt->items()) {
                if (!(wrapped_ && isEnvelopeKey(k))) {
                    metaInner[k] = v;
                }
            }
        }
        if (unsetIt != metaIt->end()) {
            for (const auto& kVal : *unsetIt) {
                const std::string key = kVal.get<std::string>();
                if (!(wrapped_ && isEnvelopeKey(key))) {
                    metaInner.erase(key);
                }
            }
        }
    }

    // Validate full staged document before committing (ASTRA-DOC-CPP-18).
    std::string validationErr;
    if (!validateScriptInnerDocument(innerDocConstRef(working, wrapped_), validationErr)) {
        return failDelta("invalid_document", std::move(validationErr));
    }
    if (!savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
        return failDelta("invalid_document", "Resulting document exceeds maximum JSON nesting depth");
    }

    const bool changed = (working != doc_);
    std::int64_t nextRevision = revision_;
    Ordered inverseDelta = Ordered::object();
    if (changed) {
        if (revision_ == std::numeric_limits<std::int64_t>::max()) {
            return failDelta("invalid_argument", "Script revision overflow");
        }
        inverseDelta = computeScriptDelta(working, doc_, wrapped_);
        nextRevision = revision_ + 1;
    }

    ScriptApplyDeltaOutcome out;
    out.ok = true;
    out.changed = changed;
    out.revision = nextRevision;
    if (includeDocument) {
        out.document = changed ? working : doc_;
    }
    out.inverseDelta = std::move(inverseDelta);

    // Prepare outcome and caller serialization BEFORE committing live state (ASTRA-DOC-CPP-6).
    if (prepare != nullptr) {
        prepare(out, ctx);
    }

    if (changed) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    return true;
}

std::string ScriptDocumentCore::getSnapshot(int indent) const {
    return savejson::stringifyExact(doc_, indent);
}

} // namespace nodetool::document_cores::script
