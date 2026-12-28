#include "storyboard_core.h"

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

namespace nodetool::document_cores::storyboard {

namespace {

namespace savejson = nodetool::document_cores::savejson;
using Ordered = savejson::Ordered;

constexpr std::size_t kSceneClipMinShots = 2;
constexpr std::size_t kMaxReferenceEntries = 32;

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

StoryboardOpOutcome makeOutcomeError(
    std::string code,
    std::string message,
    std::int64_t revision,
    std::optional<std::size_t> failedIndex = std::nullopt) {
    StoryboardOpOutcome out;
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
    Ambiguous
};

struct ResolveResult {
    ResolveStatus status = ResolveStatus::NotFound;
    std::string id;
};

ResolveResult resolveIdDetailed(std::string_view input, const std::vector<std::string>& authorized) {
    if (input.empty()) {
        return {};
    }
    for (const auto& id : authorized) {
        if (id == input) {
            return {ResolveStatus::Found, id};
        }
    }
    if (!isLowerHexOfLength(input, 12U)) {
        return {};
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
        return {ResolveStatus::Found, *match};
    }
    return {};
}

OpExecResult makeResolveError(ResolveStatus status, std::string_view label) {
    if (status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", std::string(label) + " id prefix is ambiguous");
    }
    return makeOpError("not_found", std::string(label) + " not found");
}

bool isValidFullIdentifier(const Ordered& val) {
    if (!val.is_string()) {
        return false;
    }
    const std::string text = val.get<std::string>();
    if (trimCopy(text).empty()) {
        return false;
    }
    return !isLowerHexOfLength(text, 12U);
}

bool isFiniteNumber(const Ordered& val) {
    return val.is_number() && std::isfinite(val.get<double>());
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

bool isNonNegativeInt(const Ordered& val, std::int64_t& out) {
    return isSignedInt(val, out) && out >= 0;
}

// Validates an array index consistently on 32-bit WASM and 64-bit native targets.
// Rejects negative, fractional, non-finite, and oversized (> INT32_MAX) values.
bool isSafeNonNegativeIndex(const Ordered& val, std::size_t& out) {
    std::int64_t raw = 0;
    if (!isNonNegativeInt(val, raw)) {
        return false;
    }
    const std::uint64_t maxIndex = static_cast<std::uint64_t>(std::min<std::uint64_t>(
        static_cast<std::uint64_t>(std::numeric_limits<std::int32_t>::max()),
        static_cast<std::uint64_t>(std::numeric_limits<std::size_t>::max())));
    if (static_cast<std::uint64_t>(raw) > maxIndex) {
        return false;
    }
    out = static_cast<std::size_t>(raw);
    return true;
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

int getIntOr(const Ordered& obj, std::string_view key, int fallback = 0) {
    if (!obj.is_object()) {
        return fallback;
    }
    const auto it = obj.find(std::string(key));
    if (it == obj.end() || !it->is_number()) {
        return fallback;
    }
    if (it->is_number_integer()) {
        const auto v = it->get<std::int64_t>();
        if (v < std::numeric_limits<int>::min() || v > std::numeric_limits<int>::max()) {
            return fallback;
        }
        return static_cast<int>(v);
    }
    if (it->is_number_unsigned()) {
        const auto v = it->get<std::uint64_t>();
        if (v > static_cast<std::uint64_t>(std::numeric_limits<int>::max())) {
            return fallback;
        }
        return static_cast<int>(v);
    }
    const double d = it->get<double>();
    if (!std::isfinite(d) ||
        d < static_cast<double>(std::numeric_limits<int>::min()) ||
        d > static_cast<double>(std::numeric_limits<int>::max())) {
        return fallback;
    }
    return static_cast<int>(d);
}

bool isEnvelopeKey(std::string_view key) {
    return key == "id" || key == "projectId" || key == "name" ||
           key == "timelineId" || key == "createdAt" || key == "updatedAt";
}

Ordered& innerDocRef(Ordered& root, bool wrapped) {
    return wrapped ? root["document"] : root;
}

const Ordered& innerDocConstRef(const Ordered& root, bool wrapped) {
    return wrapped ? root.at("document") : root;
}

bool isValidShotStatus(std::string_view status) {
    return status == "planned" || status == "keyframe_generating" ||
           status == "keyframe_ready" || status == "approved" ||
           status == "clip_generating" || status == "rendered" ||
           status == "failed";
}

bool isValidRenderMode(std::string_view mode) {
    return mode == "keyframe" || mode == "direct" || mode == "reference";
}

bool isValidSetupStage(std::string_view stage) {
    return stage == "idea" || stage == "beats" || stage == "genre" ||
           stage == "review" || stage == "entities" || stage == "look" ||
           stage == "done";
}

bool validateIdArray(const Ordered& val) {
    if (!val.is_array()) {
        return false;
    }
    std::unordered_set<std::string> seen;
    for (const auto& entry : val) {
        if (!isValidFullIdentifier(entry)) {
            return false;
        }
        if (!seen.insert(entry.get<std::string>()).second) {
            return false;
        }
    }
    return true;
}

bool validateReferences(const Ordered& val, bool bindings) {
    if (!val.is_array() || val.size() > kMaxReferenceEntries) {
        return false;
    }
    for (const auto& entry : val) {
        if (!entry.is_object()) {
            return false;
        }
        if (bindings) {
            const auto assetIt = entry.find("asset_id");
            const auto kindIt = entry.find("kind");
            if (assetIt == entry.end() || !isValidFullIdentifier(*assetIt)) {
                return false;
            }
            const std::string kind = (kindIt != entry.end() && kindIt->is_string()) ? kindIt->get<std::string>() : "";
            if (kind != "product" && kind != "character" && kind != "location" && kind != "style") {
                return false;
            }
            const auto entIt = entry.find("entity_id");
            if (entIt != entry.end() && !isValidFullIdentifier(*entIt)) {
                return false;
            }
            const auto lblIt = entry.find("label");
            if (lblIt != entry.end() && (!lblIt->is_string() || trimCopy(lblIt->get<std::string>()).empty())) {
                return false;
            }
        } else {
            const auto uriIt = entry.find("uri");
            if (uriIt == entry.end() || !uriIt->is_string() || trimCopy(uriIt->get<std::string>()).empty()) {
                return false;
            }
            const std::string uri = uriIt->get<std::string>();
            for (const std::string_view scheme : {std::string_view{"asset://"}, std::string_view{"entity://"}}) {
                if (std::string_view(uri).starts_with(scheme)) {
                    const Ordered tail(uri.substr(scheme.size()));
                    if (!isValidFullIdentifier(tail)) {
                        return false;
                    }
                }
            }
            for (const std::string_view key : {std::string_view{"name"}, std::string_view{"revision"}}) {
                const auto it = entry.find(std::string(key));
                if (it != entry.end() && (!it->is_string() || trimCopy(it->get<std::string>()).empty())) {
                    return false;
                }
            }
        }
    }
    return true;
}

bool validateUniqueObjectIds(const Ordered& arr, std::string_view label, std::string& errorOut) {
    if (!arr.is_array()) {
        errorOut = std::string(label) + " must be an array";
        return false;
    }
    std::unordered_set<std::string> seen;
    seen.reserve(arr.size());
    for (const auto& entry : arr) {
        if (!entry.is_object()) {
            errorOut = "Each " + std::string(label) + " entry must be an object";
            return false;
        }
        const auto idIt = entry.find("id");
        if (idIt == entry.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
            errorOut = "Each " + std::string(label) + " entry requires a unique non-empty id";
            return false;
        }
        if (!seen.insert(idIt->get<std::string>()).second) {
            errorOut = "Duplicate id in " + std::string(label) + ": " + idIt->get<std::string>();
            return false;
        }
    }
    return true;
}

bool isAllowedShotPatchField(std::string_view key) {
    return key == "id" || key == "type" || key == "index" || key == "action" ||
           key == "status" || key == "failure_reason" || key == "slug" ||
           key == "dialogue" || key == "narration" || key == "motion" ||
           key == "end_state" || key == "sound" || key == "notes" ||
           key == "camera" || key == "graphics" || key == "duration_seconds" ||
           key == "duration_source" || key == "keyframe" || key == "clip" ||
           key == "keyframe_versions" || key == "clip_versions" ||
           key == "clip_edits" || key == "take_notes" || key == "still_model" ||
           key == "clip_model" || key == "entity_ids" || key == "location_id" ||
           key == "script_line_ids" || key == "script_text_snapshot" ||
           key == "render_mode" || key == "scene_id" || key == "production" ||
           key == "look_preset_ids" || key == "covered_by" || key == "cost_estimate";
}

bool isMandatoryShotField(std::string_view key) {
    return key == "id" || key == "type" || key == "index" || key == "action" || key == "status";
}

bool validateShotObject(const Ordered& shot, std::string& errorOut, bool requireStrictStatus = false) {
    if (!shot.is_object()) {
        errorOut = "Each storyboard shot must be an object";
        return false;
    }
    const auto idIt = shot.find("id");
    if (idIt == shot.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
        errorOut = "Each storyboard shot requires a unique non-empty id";
        return false;
    }
    const auto typeIt = shot.find("type");
    if (typeIt != shot.end() && (!typeIt->is_string() || typeIt->get<std::string>() != "shot")) {
        errorOut = "Shot type must be 'shot'";
        return false;
    }
    const auto indexIt = shot.find("index");
    if (indexIt != shot.end() && !isFiniteNumber(*indexIt)) {
        errorOut = "Shot index must be a finite number";
        return false;
    }
    const auto actionIt = shot.find("action");
    if (actionIt != shot.end() && !actionIt->is_string()) {
        errorOut = "Shot action must be a string";
        return false;
    }
    const auto statusIt = shot.find("status");
    if (statusIt != shot.end()) {
        if (!statusIt->is_string() || trimCopy(statusIt->get<std::string>()).empty()) {
            errorOut = "Shot status must be a non-empty string";
            return false;
        }
        if (requireStrictStatus && !isValidShotStatus(statusIt->get<std::string>())) {
            errorOut = "Shot status is invalid";
            return false;
        }
    }
    const auto durIt = shot.find("duration_seconds");
    if (durIt != shot.end() && !durIt->is_null() && (!isFiniteNumber(*durIt) || durIt->get<double>() <= 0.0)) {
        errorOut = "Shot duration_seconds must be a positive finite number";
        return false;
    }
    const auto durSrcIt = shot.find("duration_source");
    if (durSrcIt != shot.end() && !durSrcIt->is_null() &&
        (!durSrcIt->is_string() ||
         (durSrcIt->get<std::string>() != "manual" && durSrcIt->get<std::string>() != "audio"))) {
        errorOut = "Shot duration_source must be 'manual' or 'audio'";
        return false;
    }
    const auto rmIt = shot.find("render_mode");
    if (rmIt != shot.end() && !rmIt->is_null() &&
        (!rmIt->is_string() || !isValidRenderMode(rmIt->get<std::string>()))) {
        errorOut = "Shot render_mode is invalid";
        return false;
    }
    for (const char* textKey : {"failure_reason", "slug", "dialogue", "narration", "motion",
                                "end_state", "sound", "notes", "script_text_snapshot",
                                "scene_id", "location_id"}) {
        const auto it = shot.find(textKey);
        if (it != shot.end() && !it->is_null() && !it->is_string()) {
            errorOut = std::string("Shot ") + textKey + " must be a string";
            return false;
        }
    }
    for (const char* objKey : {"camera", "graphics", "still_model", "clip_model", "production"}) {
        const auto it = shot.find(objKey);
        if (it != shot.end() && !it->is_null() && !it->is_object()) {
            errorOut = std::string("Shot ") + objKey + " must be an object";
            return false;
        }
    }
    for (const char* nullableObjKey : {"keyframe", "clip", "covered_by"}) {
        const auto it = shot.find(nullableObjKey);
        if (it != shot.end() && !it->is_null() && !it->is_object()) {
            errorOut = std::string("Shot ") + nullableObjKey + " must be an object or null";
            return false;
        }
    }
    for (const char* arrKey : {"keyframe_versions", "clip_versions", "clip_edits", "take_notes",
                               "entity_ids", "script_line_ids", "look_preset_ids"}) {
        const auto it = shot.find(arrKey);
        if (it != shot.end() && !it->is_null() && !it->is_array()) {
            errorOut = std::string("Shot ") + arrKey + " must be an array";
            return false;
        }
    }
    return true;
}

bool normalizeShotCameraInPlace(Ordered& shot, std::string& errorOut) {
    if (!shot.is_object()) {
        return true;
    }
    const auto it = shot.find("camera");
    if (it == shot.end() || it->is_null() || it->is_object()) {
        return true;
    }
    if (it->is_string()) {
        const std::string trimmed = trimCopy(it->get_ref<const std::string&>());
        if (trimmed.empty()) {
            shot.erase(it);
        } else {
            Ordered cam = Ordered::object();
            cam["movement"] = trimmed;
            *it = std::move(cam);
        }
        return true;
    }
    const std::string shotId = getStringOr(shot, "id");
    errorOut = shotId.empty()
        ? "Shot camera must be an object or string"
        : ("Shot " + shotId + " camera must be an object or string");
    return false;
}

bool normalizeStoryboardInnerDocumentInPlace(Ordered& doc, std::string& errorOut) {
    if (!doc.is_object()) {
        return true;
    }
    const auto shotsIt = doc.find("shots");
    if (shotsIt == doc.end() || !shotsIt->is_array()) {
        return true;
    }
    for (auto& shot : *shotsIt) {
        if (!normalizeShotCameraInPlace(shot, errorOut)) {
            return false;
        }
    }
    return true;
}

bool validateStoryboardInnerDocument(const Ordered& doc, std::string& errorOut) {
    if (!doc.is_object()) {
        errorOut = "Storyboard document must be a JSON object";
        return false;
    }
    const auto shotsIt = doc.find("shots");
    if (shotsIt == doc.end() || !shotsIt->is_array()) {
        errorOut = "Storyboard document requires a shots array";
        return false;
    }
    std::unordered_set<std::string> shotIds;
    shotIds.reserve(shotsIt->size());
    for (const auto& shot : *shotsIt) {
        if (!validateShotObject(shot, errorOut)) {
            return false;
        }
        const std::string id = getStringOr(shot, "id");
        if (!shotIds.insert(id).second) {
            errorOut = "Each storyboard shot requires a unique non-empty id";
            return false;
        }
    }
    const auto beatsIt = doc.find("beats");
    if (beatsIt != doc.end() && !validateUniqueObjectIds(*beatsIt, "beats", errorOut)) {
        return false;
    }
    const auto clipsIt = doc.find("scene_clips");
    if (clipsIt != doc.end() && !validateUniqueObjectIds(*clipsIt, "scene_clips", errorOut)) {
        return false;
    }
    const auto spIt = doc.find("screenplay");
    if (spIt != doc.end() && spIt->is_object()) {
        const auto scIt = spIt->find("scenes");
        if (scIt != spIt->end() && !validateUniqueObjectIds(*scIt, "scenes", errorOut)) {
            return false;
        }
    }
    return true;
}

// ── Sanitization & media helpers ────────────────────────────────────────────

Ordered sanitizeModelRef(const Ordered& model) {
    if (!model.is_object()) {
        return model;
    }
    Ordered clean = Ordered::object();
    if (model.contains("id")) {
        clean["id"] = model["id"];
    }
    if (model.contains("provider")) {
        clean["provider"] = model["provider"];
    }
    const auto nameIt = model.find("name");
    if (nameIt != model.end() && nameIt->is_string() && !nameIt->get<std::string>().empty()) {
        clean["name"] = *nameIt;
    }
    return clean;
}

void sanitizeShotModelRefsInPlace(Ordered& shot) {
    if (!shot.is_object()) {
        return;
    }
    const auto stillIt = shot.find("still_model");
    if (stillIt != shot.end() && stillIt->is_object()) {
        *stillIt = sanitizeModelRef(*stillIt);
    }
    const auto clipIt = shot.find("clip_model");
    if (clipIt != shot.end() && clipIt->is_object()) {
        *clipIt = sanitizeModelRef(*clipIt);
    }
}

Ordered sanitizeOneTake(const Ordered& dir) {
    if (!dir.is_object()) {
        return dir;
    }
    Ordered out = dir;
    out.erase("reference_shot_ids");
    out.erase("reference_entity_ids");
    const auto modelIt = out.find("model");
    if (modelIt != out.end() && modelIt->is_object()) {
        *modelIt = sanitizeModelRef(*modelIt);
    }
    return out;
}

Ordered sanitizeSceneClip(const Ordered& dir) {
    if (!dir.is_object()) {
        return dir;
    }
    Ordered out = dir;
    const auto modelIt = out.find("model");
    if (modelIt != out.end() && modelIt->is_object()) {
        *modelIt = sanitizeModelRef(*modelIt);
    }
    return out;
}

bool sameMediaRef(const Ordered& a, const Ordered& b) {
    if (!a.is_object() || !b.is_object()) {
        return false;
    }
    const std::string bAsset = getStringOr(b, "asset_id");
    if (!bAsset.empty()) {
        return getStringOr(a, "asset_id") == bAsset;
    }
    return getStringOr(a, "uri") == getStringOr(b, "uri");
}

bool hasShotRenderedMedia(const Ordered& shot) {
    const auto kfIt = shot.find("keyframe");
    if (kfIt != shot.end() && kfIt->is_object()) {
        return true;
    }
    const auto clIt = shot.find("clip");
    if (clIt != shot.end() && clIt->is_object()) {
        return true;
    }
    const auto kfvIt = shot.find("keyframe_versions");
    if (kfvIt != shot.end() && kfvIt->is_array() && !kfvIt->empty()) {
        return true;
    }
    const auto clvIt = shot.find("clip_versions");
    if (clvIt != shot.end() && clvIt->is_array() && !clvIt->empty()) {
        return true;
    }
    return false;
}

std::vector<std::string> collectShotIds(const Ordered& innerDoc) {
    std::vector<std::string> ids;
    const auto it = innerDoc.find("shots");
    if (it != innerDoc.end() && it->is_array()) {
        ids.reserve(it->size());
        for (const auto& shot : *it) {
            ids.push_back(getStringOr(shot, "id"));
        }
    }
    return ids;
}

std::vector<std::string> collectSceneIds(const Ordered& innerDoc) {
    std::vector<std::string> ids;
    const auto spIt = innerDoc.find("screenplay");
    if (spIt != innerDoc.end() && spIt->is_object()) {
        const auto scIt = spIt->find("scenes");
        if (scIt != spIt->end() && scIt->is_array()) {
            ids.reserve(scIt->size());
            for (const auto& sc : *scIt) {
                ids.push_back(getStringOr(sc, "id"));
            }
        }
    }
    return ids;
}

std::vector<std::string> collectBeatIds(const Ordered& innerDoc) {
    std::vector<std::string> ids;
    const auto it = innerDoc.find("beats");
    if (it != innerDoc.end() && it->is_array()) {
        ids.reserve(it->size());
        for (const auto& beat : *it) {
            ids.push_back(getStringOr(beat, "id"));
        }
    }
    return ids;
}

std::vector<std::string> collectSceneClipIds(const Ordered& innerDoc) {
    std::vector<std::string> ids;
    const auto it = innerDoc.find("scene_clips");
    if (it != innerDoc.end() && it->is_array()) {
        ids.reserve(it->size());
        for (const auto& clip : *it) {
            ids.push_back(getStringOr(clip, "id"));
        }
    }
    return ids;
}

std::vector<std::string> collectEntityIds(
    const Ordered& innerDoc,
    const Ordered* shot = nullptr,
    const Ordered* currentIds = nullptr) {
    std::vector<std::string> ids;
    std::unordered_set<std::string> seen;
    auto pushFrom = [&](const Ordered& arr) {
        if (!arr.is_array()) {
            return;
        }
        for (const auto& v : arr) {
            if (v.is_string() && !v.get<std::string>().empty() &&
                seen.insert(v.get<std::string>()).second) {
                ids.push_back(v.get<std::string>());
            }
        }
    };
    const auto boardIt = innerDoc.find("entityIds");
    if (boardIt != innerDoc.end()) {
        pushFrom(*boardIt);
    }
    if (currentIds != nullptr) {
        pushFrom(*currentIds);
    }
    if (shot != nullptr) {
        const auto shotEntIt = shot->find("entity_ids");
        if (shotEntIt != shot->end()) {
            pushFrom(*shotEntIt);
        }
    }
    return ids;
}

std::optional<std::size_t> findShotIndex(const Ordered& innerDoc, std::string_view shotId) {
    const auto it = innerDoc.find("shots");
    if (it == innerDoc.end() || !it->is_array()) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < it->size(); ++i) {
        if (getStringOr((*it)[i], "id") == shotId) {
            return i;
        }
    }
    return std::nullopt;
}

std::optional<std::size_t> findBeatIndex(const Ordered& innerDoc, std::string_view beatId) {
    const auto it = innerDoc.find("beats");
    if (it == innerDoc.end() || !it->is_array()) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < it->size(); ++i) {
        if (getStringOr((*it)[i], "id") == beatId) {
            return i;
        }
    }
    return std::nullopt;
}

// ── Scene ordering & structural invariants ──────────────────────────────────

std::vector<Ordered> sceneOrderedShots(const std::vector<Ordered>& source) {
    std::vector<Ordered> sorted = source;
    std::stable_sort(sorted.begin(), sorted.end(), [](const Ordered& a, const Ordered& b) {
        return getIntOr(a, "index", 0) < getIntOr(b, "index", 0);
    });
    std::vector<std::string> sceneOrder;
    for (const auto& shot : sorted) {
        const std::string sid = getStringOr(shot, "scene_id");
        if (std::find(sceneOrder.begin(), sceneOrder.end(), sid) == sceneOrder.end()) {
            sceneOrder.push_back(sid);
        }
    }
    std::vector<Ordered> grouped;
    grouped.reserve(sorted.size());
    for (const auto& sid : sceneOrder) {
        for (const auto& shot : sorted) {
            if (getStringOr(shot, "scene_id") == sid) {
                grouped.push_back(shot);
            }
        }
    }
    return grouped;
}

std::vector<Ordered> shotsArrayToVec(const Ordered& shotsArr) {
    std::vector<Ordered> out;
    if (shotsArr.is_array()) {
        out.reserve(shotsArr.size());
        for (const auto& shot : shotsArr) {
            out.push_back(shot);
        }
    }
    return out;
}

bool scenesAreContiguous(const std::vector<Ordered>& shots) {
    std::unordered_set<std::string> started;
    std::string previous;
    for (std::size_t i = 0; i < shots.size(); ++i) {
        const std::string key = getStringOr(shots[i], "scene_id");
        if (i > 0U && key == previous) {
            continue;
        }
        if (!started.insert(key).second) {
            return false;
        }
        previous = key;
    }
    return true;
}

void syncBeatsAfterStructural(Ordered& innerDoc) {
    const auto beatsIt = innerDoc.find("beats");
    if (beatsIt == innerDoc.end() || !beatsIt->is_array() || beatsIt->empty()) {
        return;
    }
    std::unordered_map<std::string, std::size_t> shotIndexById;
    const auto& shots = innerDoc["shots"];
    for (std::size_t i = 0; i < shots.size(); ++i) {
        shotIndexById.emplace(getStringOr(shots[i], "id"), i);
    }

    Ordered& beats = *beatsIt;
    for (auto& beat : beats) {
        const std::string linked = getStringOr(beat, "shot_id");
        if (!linked.empty() && shotIndexById.find(linked) == shotIndexById.end()) {
            beat["shot_id"] = nullptr;
        }
    }

    std::vector<std::size_t> linkedPositions;
    std::vector<Ordered> linkedBeats;
    for (std::size_t pos = 0; pos < beats.size(); ++pos) {
        const std::string linked = getStringOr(beats[pos], "shot_id");
        if (!linked.empty() && shotIndexById.find(linked) != shotIndexById.end()) {
            linkedPositions.push_back(pos);
            linkedBeats.push_back(beats[pos]);
        }
    }
    std::stable_sort(linkedBeats.begin(), linkedBeats.end(), [&](const Ordered& a, const Ordered& b) {
        return shotIndexById.at(getStringOr(a, "shot_id")) < shotIndexById.at(getStringOr(b, "shot_id"));
    });
    for (std::size_t i = 0; i < linkedPositions.size(); ++i) {
        beats[linkedPositions[i]] = std::move(linkedBeats[i]);
    }
}

void syncBeatsAfterShotPatch(Ordered& innerDoc, std::string_view shotId, const Ordered& patch) {
    const auto beatsIt = innerDoc.find("beats");
    if (beatsIt == innerDoc.end() || !beatsIt->is_array() || beatsIt->empty()) {
        return;
    }
    const bool hasAction = patch.contains("action") && patch["action"].is_string();
    const bool hasSlug = patch.contains("slug") && patch["slug"].is_string();
    const bool hasDur = patch.contains("duration_seconds") && isFiniteNumber(patch["duration_seconds"]);
    const bool hasEnt = patch.contains("entity_ids") && patch["entity_ids"].is_array();
    if (!hasAction && !hasSlug && !hasDur && !hasEnt) {
        return;
    }
    for (auto& beat : *beatsIt) {
        if (getStringOr(beat, "shot_id") != shotId) {
            continue;
        }
        if (hasAction) {
            beat["line"] = patch["action"];
        }
        if (hasSlug) {
            const std::string trimmed = trimCopy(patch["slug"].get<std::string>());
            if (!trimmed.empty()) {
                beat["label"] = trimmed;
            }
        }
        if (hasDur) {
            beat["duration_seconds"] = patch["duration_seconds"];
        }
        if (hasEnt) {
            beat["entity_ids"] = patch["entity_ids"];
        }
    }
}

bool ensureMinimalScreenplay(
    Ordered& doc,
    bool wrapped,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal,
    Ordered& idMap,
    OpError& errorOut) {
    Ordered& inner = innerDocRef(doc, wrapped);
    if (inner.contains("screenplay") && inner["screenplay"].is_object()) {
        return true;
    }
    const std::string spId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
    const auto existingShots = collectShotIds(inner);
    const auto existingScenes = collectSceneIds(inner);
    if (std::find(existingShots.begin(), existingShots.end(), spId) != existingShots.end() ||
        std::find(existingScenes.begin(), existingScenes.end(), spId) != existingScenes.end()) {
        errorOut = OpError{"duplicate_id", "Minted screenplay id collides with an existing id: " + spId};
        return false;
    }
    const std::string title = wrapped ? getStringOr(doc, "name") : getStringOr(inner, "name");
    idMap["screenplay"] = spId;
    Ordered sp = Ordered::object();
    sp["type"] = "screenplay";
    sp["id"] = spId;
    sp["title"] = title;
    sp["shots"] = Ordered::array();
    innerDocRef(doc, wrapped)["screenplay"] = std::move(sp);
    return true;
}

bool applyStructuralRestamp(
    Ordered& doc,
    bool wrapped,
    std::vector<Ordered> proposedShots,
    std::optional<Ordered> proposedScenes,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal,
    Ordered& idMap,
    OpError& errorOut) {
    for (std::size_t i = 0; i < proposedShots.size(); ++i) {
        proposedShots[i]["index"] = static_cast<int>(i);
    }
    std::vector<Ordered> ordered = sceneOrderedShots(proposedShots);
    Ordered nextShots = Ordered::array();
    std::unordered_set<std::string> usedScenes;
    for (std::size_t i = 0; i < ordered.size(); ++i) {
        ordered[i]["index"] = static_cast<int>(i);
        const std::string sid = getStringOr(ordered[i], "scene_id");
        if (!sid.empty()) {
            usedScenes.insert(sid);
        }
        nextShots.push_back(std::move(ordered[i]));
    }

    innerDocRef(doc, wrapped)["shots"] = std::move(nextShots);

    if (proposedScenes.has_value()) {
        Ordered kept = Ordered::array();
        for (const auto& sc : *proposedScenes) {
            if (usedScenes.find(getStringOr(sc, "id")) != usedScenes.end()) {
                kept.push_back(sc);
            }
        }
        if (!kept.empty()) {
            if (!ensureMinimalScreenplay(doc, wrapped, idSeed, batchOpIndex, mintOrdinal, idMap, errorOut)) {
                return false;
            }
            innerDocRef(doc, wrapped)["screenplay"]["scenes"] = std::move(kept);
        } else {
            Ordered& inner = innerDocRef(doc, wrapped);
            if (inner.contains("screenplay") && inner["screenplay"].is_object() &&
                inner["screenplay"].contains("scenes")) {
                inner["screenplay"]["scenes"] = Ordered::array();
            }
        }
    } else {
        Ordered& inner = innerDocRef(doc, wrapped);
        if (inner.contains("screenplay") && inner["screenplay"].is_object() &&
            inner["screenplay"].contains("scenes") && inner["screenplay"]["scenes"].is_array()) {
            Ordered kept = Ordered::array();
            for (const auto& sc : inner["screenplay"]["scenes"]) {
                if (usedScenes.find(getStringOr(sc, "id")) != usedScenes.end()) {
                    kept.push_back(sc);
                }
            }
            inner["screenplay"]["scenes"] = std::move(kept);
        }
    }

    syncBeatsAfterStructural(innerDocRef(doc, wrapped));
    return true;
}

Ordered currentScenesArray(const Ordered& innerDoc) {
    const auto spIt = innerDoc.find("screenplay");
    if (spIt != innerDoc.end() && spIt->is_object()) {
        const auto scIt = spIt->find("scenes");
        if (scIt != spIt->end() && scIt->is_array()) {
            return *scIt;
        }
    }
    return Ordered::array();
}

struct LegacySceneResult {
    bool ok = true;
    OpError error;
    std::vector<Ordered> shots;
    Ordered scenes;
    std::string legacySceneId;
    bool materialized = false;
};

LegacySceneResult materializeLegacySceneIfNeeded(
    const Ordered& innerDoc,
    const std::optional<std::string>& explicitLegacySceneId,
    const std::unordered_set<std::string>& extraReservedSceneIds,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal,
    Ordered& idMap) {
    LegacySceneResult res;
    res.shots = shotsArrayToVec(innerDoc.at("shots"));
    res.scenes = currentScenesArray(innerDoc);

    bool hasUnscened = false;
    for (const auto& shot : res.shots) {
        if (getStringOr(shot, "scene_id").empty()) {
            hasUnscened = true;
            break;
        }
    }
    if (!hasUnscened) {
        return res;
    }

    std::unordered_set<std::string> existingScenes = extraReservedSceneIds;
    for (const auto& sc : res.scenes) {
        const std::string sid = getStringOr(sc, "id");
        if (!sid.empty()) {
            existingScenes.insert(sid);
        }
    }

    if (explicitLegacySceneId.has_value() && !explicitLegacySceneId->empty()) {
        res.legacySceneId = *explicitLegacySceneId;
    } else {
        res.legacySceneId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        idMap["legacyScene"] = res.legacySceneId;
    }
    if (existingScenes.find(res.legacySceneId) != existingScenes.end()) {
        res.ok = false;
        res.error = OpError{"duplicate_id", "Scene id already exists: " + res.legacySceneId};
        return res;
    }
    for (auto& shot : res.shots) {
        if (getStringOr(shot, "scene_id").empty()) {
            shot["scene_id"] = res.legacySceneId;
        }
    }
    Ordered scene = Ordered::object();
    scene["type"] = "scene";
    scene["id"] = res.legacySceneId;
    scene["slugline"] = "";
    res.scenes.push_back(std::move(scene));
    res.materialized = true;
    return res;
}

Ordered makeBlankShot(const std::string& id, const std::string& sceneId) {
    Ordered shot = Ordered::object();
    shot["type"] = "shot";
    shot["id"] = id;
    shot["index"] = 0;
    shot["action"] = "";
    shot["status"] = "planned";
    if (!sceneId.empty()) {
        shot["scene_id"] = sceneId;
    }
    return shot;
}

// ── StoryboardDocumentDelta calculation & application ───────────────────────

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

bool indexSimpleRowsChecked(
    const Ordered& arr,
    IndexedRows& rows,
    std::string_view sectionName,
    std::string& errorOut) {
    rows = IndexedRows{};
    if (!arr.is_array()) {
        return true;
    }
    for (const auto& item : arr) {
        if (!item.is_object()) {
            errorOut = std::string(sectionName) + " entries must be objects";
            return false;
        }
        const auto idIt = item.find("id");
        if (idIt == item.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
            errorOut = std::string(sectionName) + " entries require a non-empty id";
            return false;
        }
        const std::string id = idIt->get<std::string>();
        if (rows.byId.find(id) != rows.byId.end()) {
            errorOut = "Duplicate id in " + std::string(sectionName) + ": " + id;
            return false;
        }
        rows.add(item);
    }
    return true;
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

Ordered computeShotsDelta(const Ordered& beforeShotsArr, const Ordered& afterShotsArr) {
    const IndexedRows before = indexSimpleRows(beforeShotsArr);
    const IndexedRows after = indexSimpleRows(afterShotsArr);

    std::unordered_map<std::string, std::size_t> beforeIdx;
    beforeIdx.reserve(before.ids.size());
    for (std::size_t i = 0; i < before.ids.size(); ++i) {
        beforeIdx.emplace(before.ids[i], i);
    }

    Ordered removed = Ordered::array();
    for (const auto& id : before.ids) {
        if (after.byId.find(id) == after.byId.end()) {
            removed.push_back(id);
        }
    }

    Ordered orderEntries = Ordered::array();
    Ordered fields = Ordered::array();
    for (std::size_t i = 0; i < after.ids.size(); ++i) {
        const std::string& id = after.ids[i];
        const auto oldPosIt = beforeIdx.find(id);
        if (oldPosIt == beforeIdx.end() || oldPosIt->second != i) {
            Ordered entry = Ordered::object();
            entry["at"] = static_cast<std::uint64_t>(i);
            entry["id"] = id;
            orderEntries.push_back(std::move(entry));
        }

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
        Ordered fieldEntry = Ordered::object();
        fieldEntry["id"] = id;
        fieldEntry["set"] = std::move(setObj);
        fieldEntry["unset"] = std::move(unsetArr);
        fields.push_back(std::move(fieldEntry));
    }

    Ordered delta = Ordered::object();
    if (!removed.empty()) {
        delta["removed"] = std::move(removed);
    }
    if (!orderEntries.empty()) {
        delta["order"] = std::move(orderEntries);
    }
    if (before.ids != after.ids) {
        Ordered orderIds = Ordered::array();
        for (const auto& id : after.ids) {
            orderIds.push_back(id);
        }
        delta["orderIds"] = std::move(orderIds);
    }
    if (!fields.empty()) {
        delta["fields"] = std::move(fields);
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
        if (k != "shots" && k != "screenplay" && k != "beats" && k != "scene_clips") {
            meta[k] = v;
        }
    }
    return meta;
}

Ordered computeStoryboardDelta(const Ordered& before, const Ordered& after, bool wrapped) {
    if (before == after) {
        return Ordered::object();
    }
    const Ordered& beforeInner = innerDocConstRef(before, wrapped);
    const Ordered& afterInner = innerDocConstRef(after, wrapped);
    const Ordered emptyArr = Ordered::array();

    Ordered shotsDelta = computeShotsDelta(beforeInner.at("shots"), afterInner.at("shots"));

    // Screenplay (excluding scenes) + scenes row delta
    const bool beforeHasSpKey = beforeInner.contains("screenplay");
    const bool afterHasSpKey = afterInner.contains("screenplay");
    const bool beforeHasSpObj = beforeHasSpKey && beforeInner.at("screenplay").is_object();
    const bool afterHasSpObj = afterHasSpKey && afterInner.at("screenplay").is_object();

    Ordered spDelta = Ordered::object();
    Ordered scenesDelta = Ordered::object();
    if (beforeHasSpObj || afterHasSpObj) {
        const Ordered emptyObj = Ordered::object();
        const Ordered& bSp = beforeHasSpObj ? beforeInner.at("screenplay") : emptyObj;
        const Ordered& aSp = afterHasSpObj ? afterInner.at("screenplay") : emptyObj;

        Ordered spSet = Ordered::object();
        Ordered spUnset = Ordered::array();
        if (afterHasSpObj) {
            for (const auto& [k, v] : aSp.items()) {
                if (k == "scenes") {
                    continue;
                }
                const auto oldIt = bSp.find(k);
                if (!beforeHasSpObj || oldIt == bSp.end() || *oldIt != v) {
                    spSet[k] = v;
                }
            }
            if (beforeHasSpObj) {
                for (const auto& [k, v] : bSp.items()) {
                    (void)v;
                    if (k != "scenes" && !aSp.contains(k)) {
                        spUnset.push_back(k);
                    }
                }
            }
        }
        if (beforeHasSpObj != afterHasSpObj || !spSet.empty() || !spUnset.empty()) {
            spDelta["set"] = std::move(spSet);
            spDelta["unset"] = std::move(spUnset);
            if (beforeHasSpObj != afterHasSpObj) {
                spDelta["present"] = afterHasSpObj;
            }
        }

        const bool bHasScenes = beforeHasSpObj && bSp.contains("scenes") && bSp.at("scenes").is_array();
        const bool aHasScenes = afterHasSpObj && aSp.contains("scenes") && aSp.at("scenes").is_array();
        if (bHasScenes || aHasScenes) {
            scenesDelta = computeRowDelta(
                indexSimpleRows(bHasScenes ? bSp.at("scenes") : emptyArr),
                indexSimpleRows(aHasScenes ? aSp.at("scenes") : emptyArr),
                true);
            if (bHasScenes != aHasScenes && afterHasSpObj) {
                scenesDelta["present"] = aHasScenes;
            }
        }
    }

    // Beats
    const bool bHasBeats = beforeInner.contains("beats") && beforeInner.at("beats").is_array();
    const bool aHasBeats = afterInner.contains("beats") && afterInner.at("beats").is_array();
    Ordered beatsDelta = Ordered::object();
    if (bHasBeats || aHasBeats) {
        beatsDelta = computeRowDelta(
            indexSimpleRows(bHasBeats ? beforeInner.at("beats") : emptyArr),
            indexSimpleRows(aHasBeats ? afterInner.at("beats") : emptyArr),
            true);
        if (bHasBeats != aHasBeats) {
            beatsDelta["present"] = aHasBeats;
        }
    }

    // Scene clips
    const bool bHasClips = beforeInner.contains("scene_clips") && beforeInner.at("scene_clips").is_array();
    const bool aHasClips = afterInner.contains("scene_clips") && afterInner.at("scene_clips").is_array();
    Ordered sceneClipsDelta = Ordered::object();
    if (bHasClips || aHasClips) {
        sceneClipsDelta = computeRowDelta(
            indexSimpleRows(bHasClips ? beforeInner.at("scene_clips") : emptyArr),
            indexSimpleRows(aHasClips ? afterInner.at("scene_clips") : emptyArr),
            true);
        if (bHasClips != aHasClips) {
            sceneClipsDelta["present"] = aHasClips;
        }
    }

    // Meta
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
    // Preserve exact presence vs null distinction for screenplay when transitioning out of screenplay object
    if (!afterHasSpKey && beforeHasSpKey) {
        metaUnset.push_back("screenplay");
    } else if (afterHasSpKey && !afterHasSpObj && !beforeHasSpKey) {
        metaSet["screenplay"] = afterInner.at("screenplay");
    }

    Ordered delta = Ordered::object();
    if (!shotsDelta.empty()) {
        delta["shots"] = std::move(shotsDelta);
    }
    if (!scenesDelta.empty()) {
        delta["scenes"] = std::move(scenesDelta);
    }
    if (!beatsDelta.empty()) {
        delta["beats"] = std::move(beatsDelta);
    }
    if (!sceneClipsDelta.empty()) {
        delta["sceneClips"] = std::move(sceneClipsDelta);
    }
    if (!spDelta.empty()) {
        delta["screenplay"] = std::move(spDelta);
    }
    if (!metaSet.empty() || !metaUnset.empty()) {
        Ordered metaDelta = Ordered::object();
        metaDelta["set"] = std::move(metaSet);
        metaDelta["unset"] = std::move(metaUnset);
        delta["meta"] = std::move(metaDelta);
    }

    if (!delta.empty()) {
        Ordered out = Ordered::object();
        out["kind"] = "storyboard";
        for (auto& [k, v] : delta.items()) {
            out[k] = std::move(v);
        }
        return out;
    }
    return Ordered::object();
}

bool validateExactPermutation(
    const std::vector<std::string>& candidate,
    const std::unordered_map<std::string, Ordered>& expectedById,
    std::string_view sectionName,
    std::string& errorOut) {
    if (candidate.size() != expectedById.size()) {
        errorOut = std::string(sectionName) + " order must be an exact permutation of surviving and inserted ids";
        return false;
    }
    std::unordered_set<std::string> seen;
    seen.reserve(candidate.size());
    for (const auto& id : candidate) {
        if (expectedById.find(id) == expectedById.end()) {
            errorOut = std::string(sectionName) + " order references unknown id: " + id;
            return false;
        }
        if (!seen.insert(id).second) {
            errorOut = std::string(sectionName) + " order contains duplicate id: " + id;
            return false;
        }
    }
    return true;
}

bool applyRowDeltaToIndexedChecked(
    IndexedRows& rows,
    const Ordered& rowDelta,
    std::string_view sectionName,
    std::string& errorOut) {
    if (!rowDelta.is_object()) {
        errorOut = std::string(sectionName) + " delta must be an object";
        return false;
    }
    const auto remIt = rowDelta.find("removed");
    if (remIt != rowDelta.end()) {
        if (!remIt->is_array()) {
            errorOut = std::string(sectionName) + " delta removed must be an array";
            return false;
        }
        std::unordered_set<std::string> remSet;
        for (const auto& v : *remIt) {
            if (!v.is_string() || trimCopy(v.get<std::string>()).empty()) {
                errorOut = std::string(sectionName) + " delta removed entries must be non-empty strings";
                return false;
            }
            const std::string id = v.get<std::string>();
            remSet.insert(id);
            rows.byId.erase(id);
        }
        std::vector<std::string> keptIds;
        keptIds.reserve(rows.ids.size());
        for (const auto& id : rows.ids) {
            if (remSet.find(id) == remSet.end()) {
                keptIds.push_back(id);
            }
        }
        rows.ids = std::move(keptIds);
    }

    const auto fieldsIt = rowDelta.find("fields");
    if (fieldsIt != rowDelta.end()) {
        if (!fieldsIt->is_array()) {
            errorOut = std::string(sectionName) + " delta fields must be an array";
            return false;
        }
        std::unordered_set<std::string> seenFields;
        for (const auto& entry : *fieldsIt) {
            if (!entry.is_object()) {
                errorOut = std::string(sectionName) + " delta fields entries must be objects";
                return false;
            }
            const auto idIt = entry.find("id");
            if (idIt == entry.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
                errorOut = std::string(sectionName) + " delta fields entry requires a non-empty id";
                return false;
            }
            const std::string id = idIt->get<std::string>();
            if (!seenFields.insert(id).second) {
                errorOut = std::string(sectionName) + " delta contains duplicate field entry for id: " + id;
                return false;
            }
            auto existing = rows.byId.find(id);
            if (existing == rows.byId.end()) {
                rows.ids.push_back(id);
                existing = rows.byId.emplace(id, Ordered::object()).first;
            }
            const auto setIt = entry.find("set");
            if (setIt != entry.end()) {
                if (!setIt->is_object()) {
                    errorOut = std::string(sectionName) + " delta fields.set must be an object";
                    return false;
                }
                for (const auto& [k, v] : setIt->items()) {
                    existing->second[k] = v;
                }
            }
            const auto unsetIt = entry.find("unset");
            if (unsetIt != entry.end()) {
                if (!unsetIt->is_array()) {
                    errorOut = std::string(sectionName) + " delta fields.unset must be an array";
                    return false;
                }
                for (const auto& k : *unsetIt) {
                    if (!k.is_string()) {
                        errorOut = std::string(sectionName) + " delta fields.unset entries must be strings";
                        return false;
                    }
                    existing->second.erase(k.get<std::string>());
                }
            }
        }
    }

    const auto orderIt = rowDelta.find("order");
    if (orderIt != rowDelta.end()) {
        if (!orderIt->is_array()) {
            errorOut = std::string(sectionName) + " delta order must be an array";
            return false;
        }
        std::vector<std::string> nextIds;
        nextIds.reserve(orderIt->size());
        for (const auto& idVal : *orderIt) {
            if (!idVal.is_string() || trimCopy(idVal.get<std::string>()).empty()) {
                errorOut = std::string(sectionName) + " delta order entries must be non-empty strings";
                return false;
            }
            nextIds.push_back(idVal.get<std::string>());
        }
        if (!validateExactPermutation(nextIds, rows.byId, sectionName, errorOut)) {
            return false;
        }
        rows.ids = std::move(nextIds);
    }
    return true;
}

Ordered rebuildRowWithId(const std::string& id, const Ordered& fields) {
    Ordered out = Ordered::object();
    const auto typeIt = fields.find("type");
    if (typeIt != fields.end()) {
        out["type"] = *typeIt;
    }
    out["id"] = id;
    for (const auto& [k, v] : fields.items()) {
        if (k == "type" || k == "id") {
            continue;
        }
        out[k] = v;
    }
    return out;
}

// ── Shot Structure & Authoring Ops (13) ─────────────────────────────────────

OpExecResult execAddShot(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    Ordered& inner = innerDocRef(doc, wrapped);
    OpExecResult res;

    std::string shotId;
    const auto idIt = op.find("shotId");
    if (idIt != op.end()) {
        if (!idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "addShot.shotId must be a non-empty string");
        }
        shotId = idIt->get<std::string>();
    } else {
        shotId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["shot"] = shotId;
    }
    if (findShotIndex(inner, shotId).has_value()) {
        return makeOpError("duplicate_id", "Shot id already exists: " + shotId);
    }

    std::string sceneId;
    const auto scIt = op.find("sceneId");
    if (scIt != op.end()) {
        if (scIt->is_string()) {
            const std::string rawSceneId = scIt->get<std::string>();
            if (!rawSceneId.empty()) {
                const auto resolvedScene = resolveIdDetailed(rawSceneId, collectSceneIds(inner));
                if (resolvedScene.status == ResolveStatus::Ambiguous) {
                    return makeOpError("ambiguous_id", "Scene id prefix is ambiguous: " + rawSceneId);
                }
                if (resolvedScene.status == ResolveStatus::Found) {
                    sceneId = resolvedScene.id;
                } else if (isLowerHexOfLength(rawSceneId, 12U)) {
                    return makeOpError("not_found", "Scene not found: " + rawSceneId);
                } else {
                    sceneId = rawSceneId;
                }
            }
        } else if (!scIt->is_null()) {
            return makeOpError("invalid_argument", "addShot.sceneId must be string or null");
        }
    } else {
        const auto& shots = inner["shots"];
        double maxIndex = -std::numeric_limits<double>::infinity();
        bool haveMax = false;
        for (const auto& s : shots) {
            double idx = 0.0;
            if (s.is_object()) {
                const auto idxIt = s.find("index");
                if (idxIt != s.end() && idxIt->is_number()) {
                    const double d = idxIt->get<double>();
                    if (!std::isfinite(d)) {
                        return makeOpError("invalid_document", "Shot index must be a finite number");
                    }
                    idx = d;
                }
            }
            if (!haveMax || idx >= maxIndex) {
                haveMax = true;
                maxIndex = idx;
                sceneId = getStringOr(s, "scene_id");
            }
        }
    }

    auto shotsVec = shotsArrayToVec(inner["shots"]);
    shotsVec.push_back(makeBlankShot(shotId, sceneId));
    OpError err;
    if (!applyStructuralRestamp(doc, wrapped, std::move(shotsVec), std::nullopt, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
        return makeOpError(std::move(err.code), std::move(err.message));
    }
    res.changed = true;
    return res;
}

OpExecResult execInsertShot(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    Ordered& inner = innerDocRef(doc, wrapped);
    OpExecResult res;

    std::string newShotId;
    const auto idIt = op.find("newShotId");
    if (idIt != op.end()) {
        if (!idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "insertShot.newShotId must be a non-empty string");
        }
        newShotId = idIt->get<std::string>();
    } else {
        newShotId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["shot"] = newShotId;
    }
    if (findShotIndex(inner, newShotId).has_value()) {
        return makeOpError("duplicate_id", "Shot id already exists: " + newShotId);
    }

    auto shotsVec = sceneOrderedShots(shotsArrayToVec(inner["shots"]));
    std::optional<std::size_t> afterPos;
    const auto afterIt = op.find("afterShotId");
    if (afterIt != op.end() && !afterIt->is_null()) {
        if (!afterIt->is_string() || trimCopy(afterIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "insertShot.afterShotId must be non-empty string or null");
        }
        const auto resolved = resolveIdDetailed(afterIt->get<std::string>(), collectShotIds(inner));
        if (resolved.status == ResolveStatus::Ambiguous) {
            return makeOpError("ambiguous_id", "Shot id prefix is ambiguous");
        }
        if (resolved.status == ResolveStatus::Found) {
            for (std::size_t i = 0; i < shotsVec.size(); ++i) {
                if (getStringOr(shotsVec[i], "id") == resolved.id) {
                    afterPos = i;
                    break;
                }
            }
        }
    }

    std::string sceneId;
    if (afterPos.has_value()) {
        sceneId = getStringOr(shotsVec[*afterPos], "scene_id");
        shotsVec.insert(shotsVec.begin() + static_cast<std::ptrdiff_t>(*afterPos + 1U), makeBlankShot(newShotId, sceneId));
    } else {
        if (!shotsVec.empty()) {
            sceneId = getStringOr(shotsVec.back(), "scene_id");
        }
        shotsVec.push_back(makeBlankShot(newShotId, sceneId));
    }

    OpError err;
    if (!applyStructuralRestamp(doc, wrapped, std::move(shotsVec), std::nullopt, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
        return makeOpError(std::move(err.code), std::move(err.message));
    }
    res.changed = true;
    return res;
}

OpExecResult execDuplicateShot(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto sidIt = op.find("shotId");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "duplicateShot.shotId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Shot id prefix is ambiguous");
    }
    if (resolved.status != ResolveStatus::Found) {
        return makeOpError("not_found", "Shot not found");
    }

    OpExecResult res;
    std::string newShotId;
    const auto newIdIt = op.find("newShotId");
    if (newIdIt != op.end()) {
        if (!newIdIt->is_string() || trimCopy(newIdIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "duplicateShot.newShotId must be a non-empty string");
        }
        newShotId = newIdIt->get<std::string>();
    } else {
        newShotId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["shot"] = newShotId;
    }
    if (findShotIndex(inner, newShotId).has_value()) {
        return makeOpError("duplicate_id", "Shot id already exists: " + newShotId);
    }

    auto shotsVec = sceneOrderedShots(shotsArrayToVec(inner["shots"]));
    std::optional<std::size_t> srcPos;
    for (std::size_t i = 0; i < shotsVec.size(); ++i) {
        if (getStringOr(shotsVec[i], "id") == resolved.id) {
            srcPos = i;
            break;
        }
    }
    if (!srcPos.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    Ordered copy = shotsVec[*srcPos];
    copy["id"] = newShotId;
    copy["duration_source"] = "manual";
    copy.erase("script_line_ids");
    copy.erase("script_text_snapshot");
    copy.erase("covered_by");
    sanitizeShotModelRefsInPlace(copy);

    shotsVec.insert(shotsVec.begin() + static_cast<std::ptrdiff_t>(*srcPos + 1U), std::move(copy));
    OpError err;
    if (!applyStructuralRestamp(doc, wrapped, std::move(shotsVec), std::nullopt, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
        return makeOpError(std::move(err.code), std::move(err.message));
    }
    res.changed = true;
    return res;
}

OpExecResult execRemoveShotsSet(
    Ordered& doc,
    bool wrapped,
    const std::unordered_set<std::string>& removedIds,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    Ordered& inner = innerDocRef(doc, wrapped);
    auto source = sceneOrderedShots(shotsArrayToVec(inner["shots"]));
    std::vector<Ordered> kept;
    kept.reserve(source.size());
    bool foundAny = false;
    for (auto& shot : source) {
        const std::string id = getStringOr(shot, "id");
        if (removedIds.find(id) != removedIds.end()) {
            foundAny = true;
            continue;
        }
        const auto covIt = shot.find("covered_by");
        if (covIt != shot.end() && covIt->is_object()) {
            const std::string ownerId = getStringOr(*covIt, "shot_id");
            if (removedIds.find(ownerId) != removedIds.end()) {
                shot["covered_by"] = nullptr;
                const bool hasClip = shot.contains("clip") && shot["clip"].is_object();
                if (getStringOr(shot, "status") == "rendered" && !hasClip) {
                    const bool hasKf = shot.contains("keyframe") && shot["keyframe"].is_object();
                    shot["status"] = hasKf ? "keyframe_ready" : "planned";
                }
            }
        }
        kept.push_back(std::move(shot));
    }
    if (!foundAny) {
        return makeOpError("not_found", "Shot not found");
    }
    OpExecResult res;
    OpError err;
    if (!applyStructuralRestamp(doc, wrapped, std::move(kept), std::nullopt, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
        return makeOpError(std::move(err.code), std::move(err.message));
    }
    res.changed = true;
    return res;
}

OpExecResult execRemoveShot(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto sidIt = op.find("shotId");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeShot.shotId must be a non-empty string");
    }
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(innerDocConstRef(doc, wrapped)));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    return execRemoveShotsSet(doc, wrapped, {resolved.id}, idSeed, batchOpIndex, mintOrdinal);
}

OpExecResult execRemoveShots(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto idsIt = op.find("shotIds");
    if (idsIt == op.end() || !idsIt->is_array() || idsIt->empty()) {
        return makeOpError("invalid_argument", "removeShots.shotIds must be a non-empty array");
    }
    const auto allIds = collectShotIds(innerDocConstRef(doc, wrapped));
    std::unordered_set<std::string> removed;
    for (const auto& entry : *idsIt) {
        if (!entry.is_string() || trimCopy(entry.get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "removeShots.shotIds entries must be non-empty strings");
        }
        const auto resolved = resolveIdDetailed(entry.get<std::string>(), allIds);
        if (resolved.status == ResolveStatus::Ambiguous) {
            return makeOpError("ambiguous_id", "Shot id prefix is ambiguous: " + entry.get<std::string>());
        }
        if (resolved.status == ResolveStatus::Found) {
            removed.insert(resolved.id);
        }
    }
    if (removed.empty()) {
        return makeOpError("not_found", "No matching shots found");
    }
    return execRemoveShotsSet(doc, wrapped, removed, idSeed, batchOpIndex, mintOrdinal);
}

OpExecResult execMoveShot(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto sidIt = op.find("shotId");
    const auto scIt = op.find("sceneId");
    const auto posIt = op.find("position");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "moveShot.shotId must be a non-empty string");
    }
    if (scIt == op.end() || (!scIt->is_null() && !scIt->is_string())) {
        return makeOpError("invalid_argument", "moveShot.sceneId must be string or null");
    }
    std::int64_t posVal = 0;
    if (posIt == op.end() || !isSignedInt(*posIt, posVal) ||
        posVal < std::numeric_limits<int>::min() || posVal > std::numeric_limits<int>::max()) {
        return makeOpError("invalid_argument", "moveShot.position must be a 32-bit integer");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Shot id prefix is ambiguous");
    }
    if (resolved.status != ResolveStatus::Found) {
        return makeOpError("not_found", "Shot not found");
    }

    OpExecResult res;
    std::optional<std::string> explicitLegacySceneId;
    const auto legIt = op.find("legacySceneId");
    if (legIt != op.end()) {
        if (!legIt->is_string() || trimCopy(legIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "moveShot.legacySceneId must be a non-empty string");
        }
        explicitLegacySceneId = legIt->get<std::string>();
    }

    const Ordered before = doc;
    std::vector<Ordered> ordered;
    std::optional<Ordered> nextScenes;
    std::string targetSceneId;
    if (scIt->is_string()) {
        const std::string rawSceneId = scIt->get<std::string>();
        if (!rawSceneId.empty()) {
            const auto resolvedScene = resolveIdDetailed(rawSceneId, collectSceneIds(inner));
            if (resolvedScene.status == ResolveStatus::Ambiguous) {
                return makeOpError("ambiguous_id", "Scene id prefix is ambiguous: " + rawSceneId);
            }
            if (resolvedScene.status == ResolveStatus::Found) {
                targetSceneId = resolvedScene.id;
            } else if (isLowerHexOfLength(rawSceneId, 12U)) {
                return makeOpError("not_found", "Scene not found: " + rawSceneId);
            } else {
                targetSceneId = rawSceneId;
            }
        }
    }

    if (explicitLegacySceneId.has_value()) {
        auto seeded = materializeLegacySceneIfNeeded(inner, explicitLegacySceneId, {}, idSeed, batchOpIndex, mintOrdinal, res.idMap);
        if (!seeded.ok) {
            return makeOpError(std::move(seeded.error.code), std::move(seeded.error.message));
        }
        ordered = sceneOrderedShots(seeded.shots);
        if (seeded.materialized) {
            nextScenes = std::move(seeded.scenes);
            if (targetSceneId.empty()) {
                targetSceneId = seeded.legacySceneId;
            }
        }
    } else {
        ordered = sceneOrderedShots(shotsArrayToVec(inner["shots"]));
    }

    std::optional<std::size_t> fromPos;
    for (std::size_t i = 0; i < ordered.size(); ++i) {
        if (getStringOr(ordered[i], "id") == resolved.id) {
            fromPos = i;
            break;
        }
    }
    if (!fromPos.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    Ordered moved = ordered[*fromPos];
    if (targetSceneId.empty()) {
        moved.erase("scene_id");
    } else {
        moved["scene_id"] = targetSceneId;
    }
    ordered.erase(ordered.begin() + static_cast<std::ptrdiff_t>(*fromPos));

    std::vector<std::size_t> run;
    for (std::size_t i = 0; i < ordered.size(); ++i) {
        if (getStringOr(ordered[i], "scene_id") == targetSceneId) {
            run.push_back(i);
        }
    }
    std::size_t insertAt = 0;
    if (run.empty()) {
        insertAt = std::min<std::size_t>(*fromPos, ordered.size());
    } else {
        const std::int64_t clamped = std::clamp<std::int64_t>(posVal, 0, static_cast<std::int64_t>(run.size()));
        insertAt = run.front() + static_cast<std::size_t>(clamped);
    }
    ordered.insert(ordered.begin() + static_cast<std::ptrdiff_t>(insertAt), std::move(moved));

    OpError err;
    if (!applyStructuralRestamp(doc, wrapped, std::move(ordered), std::move(nextScenes), idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
        return makeOpError(std::move(err.code), std::move(err.message));
    }
    res.changed = (doc != before);
    return res;
}

OpExecResult execNudgeShot(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto sidIt = op.find("shotId");
    const auto dirIt = op.find("direction");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "nudgeShot.shotId must be a non-empty string");
    }
    std::int64_t dir = 0;
    if (dirIt == op.end() || !isSignedInt(*dirIt, dir) || (dir != -1 && dir != 1)) {
        return makeOpError("invalid_argument", "nudgeShot.direction must be -1 or 1");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }

    auto sorted = shotsArrayToVec(inner["shots"]);
    std::stable_sort(sorted.begin(), sorted.end(), [](const Ordered& a, const Ordered& b) {
        return getIntOr(a, "index", 0) < getIntOr(b, "index", 0);
    });
    std::vector<std::pair<std::string, std::vector<Ordered>>> groups;
    for (const auto& shot : sorted) {
        const std::string sid = getStringOr(shot, "scene_id");
        auto it = std::find_if(groups.begin(), groups.end(), [&](const auto& g) { return g.first == sid; });
        if (it == groups.end()) {
            groups.push_back({sid, {}});
            it = groups.end() - 1;
        }
        it->second.push_back(shot);
    }

    for (auto& [scene, shots] : groups) {
        (void)scene;
        for (std::size_t at = 0; at < shots.size(); ++at) {
            if (getStringOr(shots[at], "id") != resolved.id) {
                continue;
            }
            const std::int64_t to = static_cast<std::int64_t>(at) + dir;
            if (to < 0 || to >= static_cast<std::int64_t>(shots.size())) {
                return makeOpError("invalid_argument", "The shot is already at the edge of its scene");
            }
            std::swap(shots[at], shots[static_cast<std::size_t>(to)]);
            std::vector<Ordered> flat;
            for (auto& entry : groups) {
                for (auto& s : entry.second) {
                    flat.push_back(std::move(s));
                }
            }
            OpExecResult res;
            OpError err;
            if (!applyStructuralRestamp(doc, wrapped, std::move(flat), std::nullopt, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
                return makeOpError(std::move(err.code), std::move(err.message));
            }
            res.changed = true;
            return res;
        }
    }
    return makeOpError("not_found", "Shot not found");
}

OpExecResult execReorderShots(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto idsIt = op.find("orderedIds");
    if (idsIt == op.end() || !idsIt->is_array()) {
        return makeOpError("invalid_argument", "reorderShots.orderedIds must be an array");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto allIds = collectShotIds(inner);
    std::unordered_map<std::string, Ordered> byId;
    for (const auto& shot : inner["shots"]) {
        byId.emplace(getStringOr(shot, "id"), shot);
    }

    std::vector<Ordered> reordered;
    reordered.reserve(allIds.size());
    std::unordered_set<std::string> placed;
    for (const auto& entry : *idsIt) {
        if (!entry.is_string() || trimCopy(entry.get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "reorderShots.orderedIds entries must be non-empty strings");
        }
        const auto resolved = resolveIdDetailed(entry.get<std::string>(), allIds);
        if (resolved.status == ResolveStatus::Ambiguous) {
            return makeOpError("ambiguous_id", "Shot id prefix is ambiguous: " + entry.get<std::string>());
        }
        if (resolved.status == ResolveStatus::Found && placed.insert(resolved.id).second) {
            reordered.push_back(byId.at(resolved.id));
        }
    }
    for (const auto& id : allIds) {
        if (placed.find(id) == placed.end()) {
            reordered.push_back(byId.at(id));
        }
    }
    if (!scenesAreContiguous(reordered)) {
        return makeOpError("invalid_argument", "Reorder cannot split a scene");
    }

    const Ordered before = doc;
    OpExecResult res;
    OpError err;
    if (!applyStructuralRestamp(doc, wrapped, std::move(reordered), std::nullopt, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
        return makeOpError(std::move(err.code), std::move(err.message));
    }
    res.changed = (doc != before);
    return res;
}

OpExecResult execUpsertShot(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto shotIt = op.find("shot");
    if (shotIt == op.end() || !shotIt->is_object()) {
        return makeOpError("invalid_argument", "upsertShot.shot must be an object");
    }
    Ordered shot = *shotIt;
    const std::string id = getStringOr(shot, "id");
    if (trimCopy(id).empty()) {
        return makeOpError("invalid_argument", "upsertShot.shot.id must be a non-empty string");
    }
    if (!shot.contains("action") || !shot["action"].is_string()) {
        return makeOpError("invalid_argument", "upsertShot.shot.action must be a string");
    }
    std::string errMsg;
    if (!normalizeShotCameraInPlace(shot, errMsg) || !validateShotObject(shot, errMsg)) {
        return makeOpError("invalid_argument", errMsg);
    }
    sanitizeShotModelRefsInPlace(shot);

    Ordered& inner = innerDocRef(doc, wrapped);
    auto& shots = inner["shots"];
    const auto existingIdx = findShotIndex(inner, id);
    OpExecResult res;
    if (existingIdx.has_value()) {
        if (shots[*existingIdx] == shot) {
            res.changed = false;
            return res;
        }
        shots[*existingIdx] = std::move(shot);
    } else {
        shots.push_back(std::move(shot));
    }
    res.changed = true;
    return res;
}

OpExecResult execPatchShotField(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto fieldIt = op.find("field");
    const auto valIt = op.find("value");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "patchShotField.shotId must be a non-empty string");
    }
    if (fieldIt == op.end() || !fieldIt->is_string() || valIt == op.end()) {
        return makeOpError("invalid_argument", "patchShotField requires field and value");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    const std::string field = fieldIt->get<std::string>();
    const Ordered& value = *valIt;

    const bool isTextField =
        field == "action" || field == "dialogue" || field == "narration" ||
        field == "motion" || field == "sound" || field == "notes" ||
        field == "end_state" || field == "slug";
    const bool isCameraField =
        field == "camera.framing" || field == "camera.angle" || field == "camera.movement" ||
        field == "camera.lens" || field == "camera.equipment";
    const bool isReferenceField =
        field == "production.references" || field == "production.reference_bindings";

    const bool valid =
        ((isTextField || isCameraField) && value.is_string()) ||
        (field == "duration_seconds" && isFiniteNumber(value) && value.get<double>() > 0.0) ||
        (field == "entity_ids" && validateIdArray(value)) ||
        (field == "location_id" && (value.is_null() || isValidFullIdentifier(value))) ||
        (field == "render_mode" && value.is_string() && isValidRenderMode(value.get<std::string>())) ||
        (isReferenceField && validateReferences(value, field == "production.reference_bindings"));

    if (!valid) {
        return makeOpError("invalid_argument", "Unsupported shot field or invalid value: " + field);
    }

    auto& shot = inner["shots"][*idx];
    const Ordered before = inner;
    if (isCameraField || isReferenceField) {
        const std::size_t dot = field.find('.');
        const std::string group = field.substr(0, dot);
        const std::string subKey = field.substr(dot + 1U);
        Ordered nested = Ordered::object();
        if (shot.contains(group)) {
            if (shot[group].is_object()) {
                nested = shot[group];
            } else if (isCameraField && shot[group].is_string()) {
                const std::string trimmed = trimCopy(shot[group].get_ref<const std::string&>());
                if (!trimmed.empty()) {
                    nested["movement"] = trimmed;
                }
            }
        }
        if (isReferenceField) {
            if (!nested.contains("schema_version")) {
                nested["schema_version"] = 1;
            }
            if (!nested.contains("speech_mode")) {
                nested["speech_mode"] = "none";
            }
            if (!nested.contains("requested_take_count")) {
                nested["requested_take_count"] = 1;
            }
        }
        nested[subKey] = value;
        shot[group] = std::move(nested);
    } else {
        shot[field] = value;
        if (field == "duration_seconds") {
            shot["duration_source"] = "manual";
        }
    }

    Ordered beatPatch = Ordered::object();
    if (field == "action" || field == "slug" || field == "duration_seconds" || field == "entity_ids") {
        beatPatch[field] = value;
        syncBeatsAfterShotPatch(inner, resolved.id, beatPatch);
    }

    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execUpdateShot(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto patchIt = op.find("patch");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "updateShot.shotId must be a non-empty string");
    }
    if (patchIt == op.end() || !patchIt->is_object()) {
        return makeOpError("invalid_argument", "updateShot.patch must be an object");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Shot id prefix is ambiguous");
    }
    if (resolved.status != ResolveStatus::Found) {
        return makeOpError("not_found", "Shot not found");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    Ordered patch = *patchIt;
    const Ordered& currentShot = inner["shots"][*idx];
    for (const auto& [k, v] : patch.items()) {
        if (!isAllowedShotPatchField(k)) {
            return makeOpError("invalid_argument", "Unsupported updateShot field: " + k);
        }
        if (k == "id") {
            if (!v.is_string() || v.get<std::string>() != resolved.id) {
                return makeOpError("invalid_argument", "updateShot.patch cannot change shot id");
            }
        } else if (k == "type") {
            if (!v.is_string() || v.get<std::string>() != "shot") {
                return makeOpError("invalid_argument", "updateShot.patch.type must be 'shot'");
            }
            if (currentShot.contains("type") && currentShot["type"] != v) {
                return makeOpError("invalid_argument", "updateShot.patch cannot change shot type");
            }
        } else if (k == "index") {
            if (!isFiniteNumber(v)) {
                return makeOpError("invalid_argument", "updateShot.patch.index must be a finite number");
            }
            if (currentShot.contains("index") && currentShot["index"] != v) {
                return makeOpError("invalid_argument", "updateShot.patch cannot change shot index");
            }
        } else if (k == "action") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "updateShot.patch.action must be a string");
            }
        } else if (k == "status") {
            if (!v.is_string() || !isValidShotStatus(v.get<std::string>())) {
                return makeOpError("invalid_argument", "updateShot.patch.status is invalid");
            }
        }
    }
    sanitizeShotModelRefsInPlace(patch);

    Ordered stagedShot = currentShot;
    const bool clearsFailure =
        patch.contains("status") && patch["status"].is_string() &&
        patch["status"].get<std::string>() != "failed" && stagedShot.contains("failure_reason");

    for (const auto& [k, v] : patch.items()) {
        if (k == "id") {
            continue;
        }
        stagedShot[k] = v;
    }
    if (clearsFailure) {
        stagedShot.erase("failure_reason");
    }
    sanitizeShotModelRefsInPlace(stagedShot);

    std::string errMsg;
    if (!normalizeShotCameraInPlace(stagedShot, errMsg) ||
        !validateShotObject(stagedShot, errMsg, patch.contains("status"))) {
        return makeOpError("invalid_argument", errMsg);
    }

    const Ordered before = inner;
    inner["shots"][*idx] = std::move(stagedShot);
    syncBeatsAfterShotPatch(inner, resolved.id, patch);

    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execApplyShotDraft(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto sidIt = op.find("shotId");
    const auto patchIt = op.find("patch");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "applyShotDraft.shotId must be a non-empty string");
    }
    if (patchIt == op.end() || !patchIt->is_object()) {
        return makeOpError("invalid_argument", "applyShotDraft.patch must be an object");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Shot id prefix is ambiguous");
    }
    if (resolved.status != ResolveStatus::Found) {
        return makeOpError("not_found", "Shot not found");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    const Ordered& currentShot = inner["shots"][*idx];
    for (const auto& [k, v] : patchIt->items()) {
        if (!isAllowedShotPatchField(k)) {
            return makeOpError("invalid_argument", "Unsupported applyShotDraft field: " + k);
        }
        if (isMandatoryShotField(k) && v.is_null()) {
            return makeOpError("invalid_argument", "applyShotDraft.patch." + k + " cannot be null");
        }
        if (k == "id") {
            if (!v.is_string() || v.get<std::string>() != resolved.id) {
                return makeOpError("invalid_argument", "applyShotDraft.patch cannot change shot id");
            }
        }
        if (k == "type") {
            if (!v.is_string() || v.get<std::string>() != "shot") {
                return makeOpError("invalid_argument", "applyShotDraft.patch.type must be 'shot'");
            }
            if (currentShot.contains("type") && currentShot["type"] != v) {
                return makeOpError("invalid_argument", "applyShotDraft.patch cannot change shot type");
            }
        }
        if (k == "index") {
            if (!isFiniteNumber(v)) {
                return makeOpError("invalid_argument", "applyShotDraft.patch.index must be a finite number");
            }
            if (currentShot.contains("index") && currentShot["index"] != v) {
                return makeOpError("invalid_argument", "applyShotDraft.patch cannot change shot index");
            }
        }
        if (k == "action" && !v.is_string()) {
            return makeOpError("invalid_argument", "applyShotDraft.patch.action must be a string");
        }
        if (k == "status" && (!v.is_string() || !isValidShotStatus(v.get<std::string>()))) {
            return makeOpError("invalid_argument", "applyShotDraft.patch.status is invalid");
        }
        if (k == "duration_seconds" && !v.is_null() && (!isFiniteNumber(v) || v.get<double>() <= 0.0)) {
            return makeOpError("invalid_argument", "applyShotDraft.patch.duration_seconds must be positive finite number or null");
        }
        if (k == "duration_source" && !v.is_null() &&
            (!v.is_string() || (v.get<std::string>() != "manual" && v.get<std::string>() != "audio"))) {
            return makeOpError("invalid_argument", "applyShotDraft.patch.duration_source must be 'manual', 'audio', or null");
        }
        if (k == "render_mode" && (!v.is_string() || !isValidRenderMode(v.get<std::string>()))) {
            return makeOpError("invalid_argument", "applyShotDraft.patch.render_mode is invalid");
        }
    }

    Ordered stagedShot = currentShot;
    for (const auto& [k, v] : patchIt->items()) {
        if (v.is_null()) {
            if (isMandatoryShotField(k)) {
                return makeOpError("invalid_argument", "applyShotDraft.patch cannot remove mandatory field: " + k);
            }
            stagedShot.erase(k);
        } else {
            stagedShot[k] = v;
        }
    }
    sanitizeShotModelRefsInPlace(stagedShot);

    std::string errMsg;
    if (!normalizeShotCameraInPlace(stagedShot, errMsg) ||
        !validateShotObject(stagedShot, errMsg, patchIt->contains("status"))) {
        return makeOpError("invalid_argument", errMsg);
    }

    const Ordered before = doc;
    OpExecResult res;

    inner["shots"][*idx] = std::move(stagedShot);
    syncBeatsAfterShotPatch(inner, resolved.id, *patchIt);

    const auto sceneIt = op.find("sceneId");
    if (sceneIt != op.end()) {
        if (!sceneIt->is_null() && !sceneIt->is_string()) {
            return makeOpError("invalid_argument", "applyShotDraft.sceneId must be string or null");
        }
        std::string desiredScene;
        if (sceneIt->is_string()) {
            const std::string rawScene = sceneIt->get<std::string>();
            if (!rawScene.empty()) {
                const auto resolvedScene = resolveIdDetailed(rawScene, collectSceneIds(inner));
                if (resolvedScene.status == ResolveStatus::Ambiguous) {
                    return makeOpError("ambiguous_id", "Scene id prefix is ambiguous: " + rawScene);
                }
                if (resolvedScene.status == ResolveStatus::Found) {
                    desiredScene = resolvedScene.id;
                } else if (isLowerHexOfLength(rawScene, 12U)) {
                    return makeOpError("not_found", "Scene not found: " + rawScene);
                } else {
                    desiredScene = rawScene;
                }
            }
        }
        const std::string currentScene = getStringOr(inner["shots"][*idx], "scene_id");
        if (currentScene != desiredScene) {
            Ordered moveOp = Ordered::object();
            moveOp["op"] = "moveShot";
            moveOp["shotId"] = resolved.id;
            moveOp["sceneId"] = desiredScene.empty() ? Ordered(nullptr) : Ordered(desiredScene);
            moveOp["position"] = std::numeric_limits<int>::max();
            if (op.contains("legacySceneId")) {
                moveOp["legacySceneId"] = op["legacySceneId"];
            }
            OpExecResult moveRes = execMoveShot(doc, wrapped, moveOp, idSeed, batchOpIndex, mintOrdinal);
            if (!moveRes.ok) {
                return moveRes;
            }
            for (const auto& [k, v] : moveRes.idMap.items()) {
                res.idMap[k] = v;
            }
        }
        const auto lightIt = op.find("lighting");
        if (!desiredScene.empty() && lightIt != op.end()) {
            if (!lightIt->is_string()) {
                return makeOpError("invalid_argument", "applyShotDraft.lighting must be a string");
            }
            Ordered& innerAfterMove = innerDocRef(doc, wrapped);
            if (innerAfterMove.contains("screenplay") && innerAfterMove["screenplay"].is_object() &&
                innerAfterMove["screenplay"].contains("scenes") && innerAfterMove["screenplay"]["scenes"].is_array()) {
                for (auto& sc : innerAfterMove["screenplay"]["scenes"]) {
                    if (getStringOr(sc, "id") == desiredScene) {
                        sc["lighting"] = *lightIt;
                        break;
                    }
                }
            }
        }
    }

    res.changed = (doc != before);
    return res;
}

OpExecResult execSetShotStatus(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto stIt = op.find("status");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setShotStatus.shotId must be a non-empty string");
    }
    if (stIt == op.end() || !stIt->is_string() || !isValidShotStatus(stIt->get<std::string>())) {
        return makeOpError("invalid_argument", "setShotStatus.status is invalid");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    auto& shot = inner["shots"][*idx];
    const Ordered before = shot;
    const std::string status = stIt->get<std::string>();
    shot["status"] = status;
    if (status == "failed") {
        const auto reasonIt = op.find("failureReason");
        if (reasonIt != op.end() && reasonIt->is_string()) {
            const std::string trimmed = trimCopy(reasonIt->get<std::string>());
            if (!trimmed.empty()) {
                shot["failure_reason"] = trimmed;
            }
        }
    } else {
        shot.erase("failure_reason");
    }

    OpExecResult res;
    res.changed = (shot != before);
    return res;
}

// ── Media, Keyframes, Clips & Edits Ops (10) ────────────────────────────────

Ordered extractVersionsArray(const Ordered& shot, const std::string& key, const std::string& versionsKey) {
    const auto vIt = shot.find(versionsKey);
    if (vIt != shot.end() && vIt->is_array()) {
        return *vIt;
    }
    Ordered arr = Ordered::array();
    const auto curIt = shot.find(key);
    if (curIt != shot.end() && curIt->is_object()) {
        arr.push_back(*curIt);
    }
    return arr;
}

OpExecResult execAssignShotMedia(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto kindIt = op.find("mediaKind");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "assignShotMedia.shotId must be a non-empty string");
    }
    if (kindIt == op.end() || !kindIt->is_string() ||
        (kindIt->get<std::string>() != "image" && kindIt->get<std::string>() != "video")) {
        return makeOpError("invalid_argument", "assignShotMedia.mediaKind must be 'image' or 'video'");
    }
    const std::string assetId = getStringOr(op, "assetId");
    const std::string uri = getStringOr(op, "uri");
    if (assetId.empty() && uri.empty()) {
        return makeOpError("invalid_argument", "assignShotMedia requires assetId or uri");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    const std::string kind = kindIt->get<std::string>();
    const std::string key = (kind == "image") ? "keyframe" : "clip";
    const std::string versionsKey = key + "_versions";

    Ordered mediaRef = Ordered::object();
    mediaRef["type"] = kind;
    if (!assetId.empty()) {
        mediaRef["asset_id"] = assetId;
    }
    mediaRef["uri"] = !uri.empty() ? uri : ("asset://" + assetId);

    auto& shot = inner["shots"][*idx];
    const Ordered before = shot;
    Ordered versions = extractVersionsArray(shot, key, versionsKey);
    bool exists = false;
    for (const auto& entry : versions) {
        if (sameMediaRef(entry, mediaRef)) {
            exists = true;
            break;
        }
    }
    if (!exists) {
        versions.push_back(mediaRef);
    }
    shot[key] = std::move(mediaRef);
    shot[versionsKey] = std::move(versions);

    const std::string status = getStringOr(shot, "status");
    const bool hasClip = shot.contains("clip") && shot["clip"].is_object();
    std::string nextStatus = status;
    if (kind == "video") {
        nextStatus = "rendered";
    } else if (status.empty() || status == "planned" || (status == "failed" && !hasClip)) {
        nextStatus = "keyframe_ready";
    }
    shot["status"] = nextStatus;
    if (nextStatus != "failed") {
        shot.erase("failure_reason");
    }

    OpExecResult res;
    res.changed = (shot != before);
    return res;
}

OpExecResult execSetShotKeyframe(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto kfIt = op.find("keyframe");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setShotKeyframe.shotId must be a non-empty string");
    }
    if (kfIt == op.end() || !kfIt->is_object()) {
        return makeOpError("invalid_argument", "setShotKeyframe.keyframe must be an object");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    auto& shot = inner["shots"][*idx];
    const Ordered before = shot;
    Ordered versions = extractVersionsArray(shot, "keyframe", "keyframe_versions");
    bool exists = false;
    for (const auto& v : versions) {
        if (sameMediaRef(v, *kfIt)) {
            exists = true;
            break;
        }
    }
    if (!exists) {
        versions.push_back(*kfIt);
    }
    shot["keyframe"] = *kfIt;
    shot["keyframe_versions"] = std::move(versions);

    OpExecResult res;
    res.changed = (shot != before);
    return res;
}

bool recoverLegacyCoversFromFollowers(
    Ordered& innerDoc,
    std::string_view ownerId,
    Ordered& versions,
    Ordered& currentClip);

void reconcileOwnerClipCoverage(Ordered& innerDoc, std::string_view ownerId);

OpExecResult execSetShotClip(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto clipIt = op.find("clip");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setShotClip.shotId must be a non-empty string");
    }
    if (clipIt == op.end() || !clipIt->is_object()) {
        return makeOpError("invalid_argument", "setShotClip.clip must be an object");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    Ordered selected = *clipIt;
    selected.erase("waits_for_pick");

    Ordered versions = extractVersionsArray(inner["shots"][*idx], "clip", "clip_versions");
    if (inner["shots"][*idx].contains("clip") && inner["shots"][*idx]["clip"].is_object()) {
        Ordered prevClip = inner["shots"][*idx]["clip"];
        recoverLegacyCoversFromFollowers(inner, resolved.id, versions, prevClip);
    }

    const Ordered before = inner;
    auto& shot = inner["shots"][*idx];
    bool exists = false;
    for (auto& v : versions) {
        if (sameMediaRef(v, selected)) {
            exists = true;
            v.erase("waits_for_pick");
        }
    }
    if (!exists) {
        versions.push_back(selected);
    }
    shot["clip"] = std::move(selected);
    shot["clip_versions"] = std::move(versions);

    const auto editsIt = op.find("clipEdits");
    if (editsIt != op.end()) {
        if (!editsIt->is_array()) {
            return makeOpError("invalid_argument", "setShotClip.clipEdits must be an array");
        }
        shot["clip_edits"] = *editsIt;
    }

    reconcileOwnerClipCoverage(inner, resolved.id);

    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execAppendShotKeyframeVersion(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto kfIt = op.find("keyframe");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "appendShotKeyframeVersion.shotId must be a non-empty string");
    }
    if (kfIt == op.end() || !kfIt->is_object()) {
        return makeOpError("invalid_argument", "appendShotKeyframeVersion.keyframe must be an object");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    auto& shot = inner["shots"][*idx];
    Ordered versions = extractVersionsArray(shot, "keyframe", "keyframe_versions");
    for (const auto& v : versions) {
        if (sameMediaRef(v, *kfIt)) {
            OpExecResult noop;
            noop.changed = false;
            return noop;
        }
    }
    versions.push_back(*kfIt);
    shot["keyframe_versions"] = std::move(versions);
    OpExecResult res;
    res.changed = true;
    return res;
}

OpExecResult execAppendShotClipVersion(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto clipIt = op.find("clip");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "appendShotClipVersion.shotId must be a non-empty string");
    }
    if (clipIt == op.end() || !clipIt->is_object()) {
        return makeOpError("invalid_argument", "appendShotClipVersion.clip must be an object");
    }
    if (getStringOr(*clipIt, "asset_id").empty()) {
        return makeOpError("invalid_argument", "appendShotClipVersion.clip requires asset_id");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    auto& shot = inner["shots"][*idx];
    Ordered versions = extractVersionsArray(shot, "clip", "clip_versions");
    for (const auto& v : versions) {
        if (sameMediaRef(v, *clipIt)) {
            OpExecResult noop;
            noop.changed = false;
            return noop;
        }
    }
    versions.push_back(*clipIt);
    shot["clip_versions"] = std::move(versions);
    OpExecResult res;
    res.changed = true;
    return res;
}

Ordered computeEffectiveCovers(const Ordered& chosen, const Ordered& versions) {
    if (chosen.contains("covers") && chosen["covers"].is_array() && !chosen["covers"].empty()) {
        return chosen["covers"];
    }
    std::string baseAsset;
    if (chosen.contains("composed_from") && chosen["composed_from"].is_object()) {
        baseAsset = getStringOr(chosen["composed_from"], "base_asset_id");
    } else if (chosen.contains("take") && chosen["take"].is_object()) {
        baseAsset = getStringOr(chosen["take"], "from_asset_id");
    }
    if (!baseAsset.empty() && versions.is_array()) {
        for (const auto& v : versions) {
            if (getStringOr(v, "asset_id") == baseAsset && v.contains("covers") &&
                v["covers"].is_array() && !v["covers"].empty()) {
                return v["covers"];
            }
        }
    }
    return Ordered::array();
}

// Preserves legacy follower-only coverage onto the currently selected version
// before switching away from it or removing another version.
bool recoverLegacyCoversFromFollowers(
    Ordered& innerDoc,
    std::string_view ownerId,
    Ordered& versions,
    Ordered& currentClip) {
    if (!currentClip.is_object() || !versions.is_array()) {
        return false;
    }
    if (!computeEffectiveCovers(currentClip, versions).empty()) {
        return false;
    }
    Ordered recovered = Ordered::array();
    if (innerDoc.contains("shots") && innerDoc["shots"].is_array()) {
        for (const auto& candidate : innerDoc["shots"]) {
            const std::string cid = getStringOr(candidate, "id");
            if (cid == ownerId) {
                continue;
            }
            const auto covIt = candidate.find("covered_by");
            if (covIt != candidate.end() && covIt->is_object() &&
                getStringOr(*covIt, "shot_id") == ownerId) {
                if (recovered.empty()) {
                    Ordered selfStep = Ordered::object();
                    selfStep["shot_id"] = std::string(ownerId);
                    recovered.push_back(std::move(selfStep));
                }
                Ordered step = Ordered::object();
                step["shot_id"] = cid;
                if (covIt->contains("start_seconds")) {
                    step["start_seconds"] = (*covIt)["start_seconds"];
                }
                if (covIt->contains("end_seconds")) {
                    step["end_seconds"] = (*covIt)["end_seconds"];
                }
                recovered.push_back(std::move(step));
            }
        }
    }
    if (recovered.empty()) {
        return false;
    }
    currentClip["covers"] = recovered;
    for (auto& v : versions) {
        if (sameMediaRef(v, currentClip)) {
            if (!v.contains("covers") || !v["covers"].is_array() || v["covers"].empty()) {
                v["covers"] = recovered;
            }
        }
    }
    return true;
}

// Reconciles follower covered_by links and statuses to match the owner's
// currently selected clip version (or clears all followers when clip is absent).
void reconcileOwnerClipCoverage(Ordered& innerDoc, std::string_view ownerId) {
    const auto ownerIdx = findShotIndex(innerDoc, ownerId);
    if (!ownerIdx.has_value()) {
        return;
    }
    auto& shots = innerDoc["shots"];
    auto& owner = shots[*ownerIdx];
    Ordered effectiveCovers = Ordered::array();
    if (owner.contains("clip") && owner["clip"].is_object()) {
        const Ordered versions = extractVersionsArray(owner, "clip", "clip_versions");
        effectiveCovers = computeEffectiveCovers(owner["clip"], versions);
        if (owner.contains("covered_by") && !owner["covered_by"].is_null()) {
            owner["covered_by"] = nullptr;
        }
    }

    std::unordered_map<std::string, Ordered> coveredByMap;
    for (const auto& step : effectiveCovers) {
        if (!step.is_object()) {
            continue;
        }
        const std::string followerId = getStringOr(step, "shot_id");
        if (followerId.empty() || followerId == ownerId) {
            continue;
        }
        Ordered cov = Ordered::object();
        cov["shot_id"] = std::string(ownerId);
        if (step.contains("start_seconds")) {
            cov["start_seconds"] = step["start_seconds"];
        }
        if (step.contains("end_seconds")) {
            cov["end_seconds"] = step["end_seconds"];
        }
        coveredByMap.insert_or_assign(followerId, std::move(cov));
    }

    for (auto& candidate : shots) {
        const std::string cid = getStringOr(candidate, "id");
        if (cid == ownerId) {
            continue;
        }
        const auto mapIt = coveredByMap.find(cid);
        if (mapIt != coveredByMap.end()) {
            candidate["covered_by"] = mapIt->second;
            candidate["status"] = "rendered";
            candidate.erase("failure_reason");
        } else if (candidate.contains("covered_by") && candidate["covered_by"].is_object() &&
                   getStringOr(candidate["covered_by"], "shot_id") == ownerId) {
            candidate["covered_by"] = nullptr;
            const bool hasClip = candidate.contains("clip") && candidate["clip"].is_object();
            if (getStringOr(candidate, "status") == "rendered" && !hasClip) {
                const bool hasKf = candidate.contains("keyframe") && candidate["keyframe"].is_object();
                candidate["status"] = hasKf ? "keyframe_ready" : "planned";
            }
        }
    }
}

OpExecResult execAcceptShotKeyframeVersion(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto idxIt = op.find("versionIndex");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "acceptShotKeyframeVersion.shotId must be a non-empty string");
    }
    std::size_t versionIndex = 0;
    if (idxIt == op.end() || !isSafeNonNegativeIndex(*idxIt, versionIndex)) {
        return makeOpError("invalid_argument", "acceptShotKeyframeVersion.versionIndex must be a non-negative 32-bit integer");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Shot id prefix is ambiguous");
    }
    if (resolved.status != ResolveStatus::Found) {
        return makeOpError("not_found", "Shot not found");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    auto& shot = inner["shots"][*idx];
    const Ordered versions = extractVersionsArray(shot, "keyframe", "keyframe_versions");
    if (versionIndex >= versions.size()) {
        return makeOpError("invalid_argument", "Keyframe version index out of range");
    }
    const Ordered& chosen = versions[versionIndex];
    const std::string curStatus = getStringOr(shot, "status");
    const bool hasClip = shot.contains("clip") && shot["clip"].is_object();
    const std::string nextStatus =
        (curStatus == "keyframe_generating" || curStatus == "clip_generating")
            ? curStatus
            : (hasClip ? "rendered" : "keyframe_ready");

    const Ordered before = shot;
    shot["keyframe"] = chosen;
    shot["status"] = nextStatus;
    if (nextStatus != "failed") {
        shot.erase("failure_reason");
    }
    OpExecResult res;
    res.changed = (shot != before);
    return res;
}

OpExecResult execAcceptShotClipVersion(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto idxIt = op.find("versionIndex");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "acceptShotClipVersion.shotId must be a non-empty string");
    }
    std::size_t versionIndex = 0;
    if (idxIt == op.end() || !isSafeNonNegativeIndex(*idxIt, versionIndex)) {
        return makeOpError("invalid_argument", "acceptShotClipVersion.versionIndex must be a non-negative 32-bit integer");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Shot id prefix is ambiguous");
    }
    if (resolved.status != ResolveStatus::Found) {
        return makeOpError("not_found", "Shot not found");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    const Ordered before = inner;
    Ordered versions = extractVersionsArray(inner["shots"][*idx], "clip", "clip_versions");
    if (versionIndex >= versions.size()) {
        return makeOpError("invalid_argument", "Clip version index out of range");
    }

    // Recover legacy follower-only coverage onto the previous selected version
    // before switching to the new version so switching back restores it.
    if (inner["shots"][*idx].contains("clip") && inner["shots"][*idx]["clip"].is_object()) {
        Ordered prevClip = inner["shots"][*idx]["clip"];
        recoverLegacyCoversFromFollowers(inner, resolved.id, versions, prevClip);
    }

    Ordered chosen = versions[versionIndex];
    const bool hadWaits = chosen.contains("waits_for_pick") && chosen["waits_for_pick"].is_boolean() &&
                          chosen["waits_for_pick"].get<bool>();
    chosen.erase("waits_for_pick");

    for (auto& v : versions) {
        if (sameMediaRef(v, chosen) && v.contains("waits_for_pick")) {
            v.erase("waits_for_pick");
        }
    }

    auto& target = inner["shots"][*idx];
    target["clip"] = std::move(chosen);
    target["status"] = "rendered";
    target.erase("failure_reason");
    target["clip_versions"] = std::move(versions);
    (void)hadWaits;

    reconcileOwnerClipCoverage(inner, resolved.id);

    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execRemoveShotVersion(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto kindIt = op.find("mediaKind");
    const auto idxIt = op.find("index");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeShotVersion.shotId must be a non-empty string");
    }
    if (kindIt == op.end() || !kindIt->is_string() ||
        (kindIt->get<std::string>() != "image" && kindIt->get<std::string>() != "video")) {
        return makeOpError("invalid_argument", "removeShotVersion.mediaKind must be 'image' or 'video'");
    }
    std::size_t removeIdx = 0;
    if (idxIt == op.end() || !isSafeNonNegativeIndex(*idxIt, removeIdx)) {
        return makeOpError("invalid_argument", "removeShotVersion.index must be a non-negative 32-bit integer");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Shot id prefix is ambiguous");
    }
    if (resolved.status != ResolveStatus::Found) {
        return makeOpError("not_found", "Shot not found");
    }
    const auto shotIdx = findShotIndex(inner, resolved.id);
    if (!shotIdx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    const std::string kind = kindIt->get<std::string>();
    const std::string key = (kind == "image") ? "keyframe" : "clip";
    const std::string versionsKey = key + "_versions";

    Ordered versions = extractVersionsArray(inner["shots"][*shotIdx], key, versionsKey);
    if (removeIdx >= versions.size()) {
        return makeOpError("invalid_argument", "The take index is out of range");
    }

    if (kind == "video" && inner["shots"][*shotIdx].contains("clip") && inner["shots"][*shotIdx]["clip"].is_object()) {
        Ordered prevClip = inner["shots"][*shotIdx]["clip"];
        recoverLegacyCoversFromFollowers(inner, resolved.id, versions, prevClip);
        inner["shots"][*shotIdx]["clip"] = std::move(prevClip);
    }

    auto& shot = inner["shots"][*shotIdx];
    const bool hasCurrent = shot.contains(key) && shot[key].is_object();
    std::optional<std::size_t> selectedIdx;
    if (hasCurrent) {
        for (std::size_t v = 0; v < versions.size(); ++v) {
            if (sameMediaRef(versions[v], shot[key])) {
                selectedIdx = v;
                break;
            }
        }
    }

    versions.erase(versions.begin() + static_cast<std::ptrdiff_t>(removeIdx));
    Ordered nextVal = nullptr;
    if (!versions.empty()) {
        if (selectedIdx.has_value() && *selectedIdx == removeIdx) {
            const std::size_t pick = std::min<std::size_t>(removeIdx, versions.size() - 1U);
            nextVal = versions[pick];
        } else if (shot.contains(key)) {
            nextVal = shot[key];
        }
    }
    shot[key] = std::move(nextVal);
    shot[versionsKey] = std::move(versions);

    const std::string status = getStringOr(shot, "status");
    const bool hasStill = shot.contains("keyframe") && shot["keyframe"].is_object();
    const bool hasClip = shot.contains("clip") && shot["clip"].is_object();
    if (shot[versionsKey].empty() && kind == "image" &&
        (status == "keyframe_ready" || status == "approved" || (status == "failed" && !hasClip))) {
        shot["status"] = "planned";
    }
    if (shot[versionsKey].empty() && kind == "video" &&
        (status == "rendered" || status == "failed" || status == "clip_generating")) {
        shot["status"] = hasStill ? "keyframe_ready" : "planned";
    }

    if (kind == "video") {
        reconcileOwnerClipCoverage(inner, resolved.id);
    }

    OpExecResult res;
    res.changed = true;
    return res;
}

OpExecResult execSetShotClipEdits(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto editsIt = op.find("clipEdits");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setShotClipEdits.shotId must be a non-empty string");
    }
    if (editsIt == op.end() || !editsIt->is_array()) {
        return makeOpError("invalid_argument", "setShotClipEdits.clipEdits must be an array");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }
    auto& shot = inner["shots"][*idx];
    OpExecResult res;
    if (shot.contains("clip_edits") && shot["clip_edits"] == *editsIt) {
        res.changed = false;
        return res;
    }
    shot["clip_edits"] = *editsIt;
    res.changed = true;
    return res;
}

OpExecResult execSetShotTakeNotes(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto notesIt = op.find("takeNotes");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setShotTakeNotes.shotId must be a non-empty string");
    }
    if (notesIt == op.end() || !notesIt->is_array()) {
        return makeOpError("invalid_argument", "setShotTakeNotes.takeNotes must be an array");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Shot");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }
    auto& shot = inner["shots"][*idx];
    OpExecResult res;
    if (shot.contains("take_notes") && shot["take_notes"] == *notesIt) {
        res.changed = false;
        return res;
    }
    shot["take_notes"] = *notesIt;
    res.changed = true;
    return res;
}

// ── Scene Ops (3) ───────────────────────────────────────────────────────────

OpExecResult execCreateScene(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    Ordered& inner = innerDocRef(doc, wrapped);
    OpExecResult res;

    const auto existingScenes = collectSceneIds(inner);
    std::string sceneId;
    const auto scIdIt = op.find("sceneId");
    if (scIdIt != op.end()) {
        if (!scIdIt->is_string() || trimCopy(scIdIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "createScene.sceneId must be a non-empty string");
        }
        sceneId = scIdIt->get<std::string>();
    } else {
        sceneId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["scene"] = sceneId;
    }
    if (std::find(existingScenes.begin(), existingScenes.end(), sceneId) != existingScenes.end()) {
        return makeOpError("duplicate_id", "Scene id already exists: " + sceneId);
    }

    std::string shotId;
    const auto shIdIt = op.find("shotId");
    if (shIdIt != op.end()) {
        if (!shIdIt->is_string() || trimCopy(shIdIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "createScene.shotId must be a non-empty string");
        }
        shotId = shIdIt->get<std::string>();
    } else {
        shotId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal++);
        res.idMap["shot"] = shotId;
    }
    if (findShotIndex(inner, shotId).has_value()) {
        return makeOpError("duplicate_id", "Shot id already exists: " + shotId);
    }

    std::optional<std::string> explicitLegacySceneId;
    const auto legIt = op.find("legacySceneId");
    if (legIt != op.end()) {
        if (!legIt->is_string() || trimCopy(legIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "createScene.legacySceneId must be a non-empty string");
        }
        explicitLegacySceneId = legIt->get<std::string>();
    }

    std::unordered_set<std::string> reservedScenes = {sceneId};
    auto seeded = materializeLegacySceneIfNeeded(
        inner, explicitLegacySceneId, reservedScenes, idSeed, batchOpIndex, mintOrdinal, res.idMap);
    if (!seeded.ok) {
        return makeOpError(std::move(seeded.error.code), std::move(seeded.error.message));
    }
    auto ordered = sceneOrderedShots(seeded.shots);

    std::size_t insertAt = ordered.size();
    const auto afterIt = op.find("afterSceneId");
    if (afterIt != op.end() && !afterIt->is_null()) {
        if (!afterIt->is_string() || trimCopy(afterIt->get<std::string>()).empty()) {
            return makeOpError("invalid_argument", "createScene.afterSceneId must be non-empty string or null");
        }
        const std::string rawAfterId = afterIt->get<std::string>();
        const auto resolvedAfter = resolveIdDetailed(rawAfterId, existingScenes);
        if (resolvedAfter.status == ResolveStatus::Ambiguous) {
            return makeOpError("ambiguous_id", "Scene id prefix is ambiguous: " + rawAfterId);
        }
        const std::string afterId = (resolvedAfter.status == ResolveStatus::Found) ? resolvedAfter.id : rawAfterId;
        std::optional<std::size_t> lastOfAfter;
        for (std::size_t i = 0; i < ordered.size(); ++i) {
            if (getStringOr(ordered[i], "scene_id") == afterId) {
                lastOfAfter = i;
            }
        }
        if (lastOfAfter.has_value()) {
            insertAt = *lastOfAfter + 1U;
        }
    }

    ordered.insert(ordered.begin() + static_cast<std::ptrdiff_t>(insertAt), makeBlankShot(shotId, sceneId));

    Ordered newScene = Ordered::object();
    newScene["type"] = "scene";
    newScene["id"] = sceneId;
    newScene["slugline"] = getStringOr(op, "slugline");
    const auto lightIt = op.find("lighting");
    if (lightIt != op.end()) {
        if (!lightIt->is_string()) {
            return makeOpError("invalid_argument", "createScene.lighting must be a string");
        }
        newScene["lighting"] = *lightIt;
    }
    seeded.scenes.push_back(std::move(newScene));

    OpError err;
    if (!applyStructuralRestamp(doc, wrapped, std::move(ordered), std::move(seeded.scenes), idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
        return makeOpError(std::move(err.code), std::move(err.message));
    }
    res.changed = true;
    return res;
}

OpExecResult execUpdateScene(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto scIdIt = op.find("sceneId");
    const auto patchIt = op.find("patch");
    if (scIdIt == op.end() || !scIdIt->is_string() || trimCopy(scIdIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "updateScene.sceneId must be a non-empty string");
    }
    if (patchIt == op.end() || !patchIt->is_object()) {
        return makeOpError("invalid_argument", "updateScene.patch must be an object");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(scIdIt->get<std::string>(), collectSceneIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Scene");
    }

    for (const auto& [k, v] : patchIt->items()) {
        if (k == "slugline") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "updateScene.patch.slugline must be a string");
            }
        } else if (k == "lighting" || k == "act_id") {
            if (!v.is_null() && !v.is_string()) {
                return makeOpError("invalid_argument", "updateScene.patch." + k + " must be string or null");
            }
        } else {
            return makeOpError("invalid_argument", "Unsupported updateScene field: " + k);
        }
    }

    auto& scenes = inner["screenplay"]["scenes"];
    for (auto& sc : scenes) {
        if (getStringOr(sc, "id") != resolved.id) {
            continue;
        }
        const Ordered before = sc;
        for (const auto& [k, v] : patchIt->items()) {
            if ((k == "lighting" || k == "act_id") && v.is_null()) {
                sc.erase(k);
            } else {
                sc[k] = v;
            }
        }
        OpExecResult res;
        res.changed = (sc != before);
        return res;
    }
    return makeOpError("not_found", "Scene not found");
}

OpExecResult execMergeSceneIntoPrevious(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto scIdIt = op.find("sceneId");
    if (scIdIt == op.end() || !scIdIt->is_string() || trimCopy(scIdIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "mergeSceneIntoPrevious.sceneId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto ordered = sceneOrderedShots(shotsArrayToVec(inner["shots"]));

    std::vector<std::pair<std::string, std::vector<Ordered>>> groups;
    for (const auto& shot : ordered) {
        const std::string sid = getStringOr(shot, "scene_id");
        if (groups.empty() || groups.back().first != sid) {
            groups.push_back({sid, {}});
        }
        groups.back().second.push_back(shot);
    }

    std::vector<std::string> groupIds;
    for (const auto& [sid, _] : groups) {
        if (!sid.empty()) {
            groupIds.push_back(sid);
        }
    }
    const auto resolved = resolveIdDetailed(scIdIt->get<std::string>(), groupIds);
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Scene");
    }

    std::optional<std::size_t> targetGroup;
    for (std::size_t i = 0; i < groups.size(); ++i) {
        if (groups[i].first == resolved.id) {
            targetGroup = i;
            break;
        }
    }
    if (!targetGroup.has_value() || *targetGroup == 0U) {
        return makeOpError("invalid_argument", "Cannot merge the first scene into a previous scene");
    }

    const std::string intoScene = groups[*targetGroup - 1U].first;
    std::vector<Ordered> flat;
    for (std::size_t i = 0; i < groups.size(); ++i) {
        for (auto& shot : groups[i].second) {
            if (i == *targetGroup) {
                if (intoScene.empty()) {
                    shot.erase("scene_id");
                } else {
                    shot["scene_id"] = intoScene;
                }
            }
            flat.push_back(std::move(shot));
        }
    }

    OpExecResult res;
    OpError err;
    if (!applyStructuralRestamp(doc, wrapped, std::move(flat), std::nullopt, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
        return makeOpError(std::move(err.code), std::move(err.message));
    }
    res.changed = true;
    return res;
}

// ── Beat Ops (5) ────────────────────────────────────────────────────────────

OpExecResult execSetBeats(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto beatsIt = op.find("beats");
    if (beatsIt == op.end() || !beatsIt->is_array()) {
        return makeOpError("invalid_argument", "setBeats.beats must be an array");
    }
    std::string errMsg;
    if (!validateUniqueObjectIds(*beatsIt, "beats", errMsg)) {
        return makeOpError("invalid_argument", errMsg);
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    OpExecResult res;
    if (inner.contains("beats") && inner["beats"] == *beatsIt) {
        res.changed = false;
        return res;
    }
    inner["beats"] = *beatsIt;
    res.changed = true;
    return res;
}

OpExecResult execAddBeat(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto beatIt = op.find("beat");
    if (beatIt == op.end() || !beatIt->is_object() || trimCopy(getStringOr(*beatIt, "id")).empty()) {
        return makeOpError("invalid_argument", "addBeat.beat must be an object with a non-empty id");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const std::string beatId = getStringOr(*beatIt, "id");
    if (findBeatIndex(inner, beatId).has_value()) {
        return makeOpError("duplicate_id", "Beat id already exists: " + beatId);
    }
    const auto idxIt = op.find("index");
    std::size_t requestedIdx = 0;
    bool hasIdx = false;
    if (idxIt != op.end()) {
        if (!isSafeNonNegativeIndex(*idxIt, requestedIdx)) {
            return makeOpError("invalid_argument", "addBeat.index must be a non-negative 32-bit integer");
        }
        hasIdx = true;
    }
    if (!inner.contains("beats") || !inner["beats"].is_array()) {
        inner["beats"] = Ordered::array();
    }
    auto& beats = inner["beats"];
    const std::size_t insertAt = hasIdx ? std::min<std::size_t>(requestedIdx, beats.size()) : beats.size();
    beats.insert(beats.begin() + static_cast<std::ptrdiff_t>(insertAt), *beatIt);
    OpExecResult res;
    res.changed = true;
    return res;
}

OpExecResult execUpdateBeat(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto idIt = op.find("beatId");
    const auto patchIt = op.find("patch");
    if (idIt == op.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "updateBeat.beatId must be a non-empty string");
    }
    if (patchIt == op.end() || !patchIt->is_object()) {
        return makeOpError("invalid_argument", "updateBeat.patch must be an object");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(idIt->get<std::string>(), collectBeatIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Beat");
    }
    const auto idx = findBeatIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Beat not found");
    }

    for (const auto& [k, v] : patchIt->items()) {
        if (k == "label" || k == "line") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "updateBeat.patch." + k + " must be a string");
            }
        } else if (k == "duration_seconds") {
            if (!v.is_null() && (!isFiniteNumber(v) || v.get<double>() <= 0.0)) {
                return makeOpError("invalid_argument", "updateBeat.patch.duration_seconds must be positive finite number or null");
            }
        } else if (k == "entity_ids") {
            if (!v.is_null() && !v.is_array()) {
                return makeOpError("invalid_argument", "updateBeat.patch.entity_ids must be array or null");
            }
        } else if (k == "shot_id") {
            if (!v.is_null() && !v.is_string()) {
                return makeOpError("invalid_argument", "updateBeat.patch.shot_id must be string or null");
            }
        } else {
            return makeOpError("invalid_argument", "Unsupported updateBeat field: " + k);
        }
    }

    const Ordered before = inner;
    auto& beat = inner["beats"][*idx];
    for (const auto& [k, v] : patchIt->items()) {
        if ((k == "duration_seconds" || k == "entity_ids") && v.is_null()) {
            beat.erase(k);
        } else {
            beat[k] = v;
        }
    }

    const std::string linkedShotId = getStringOr(beat, "shot_id");
    if (!linkedShotId.empty()) {
        const auto shotIdx = findShotIndex(inner, linkedShotId);
        if (shotIdx.has_value()) {
            auto& shot = inner["shots"][*shotIdx];
            if (patchIt->contains("line") && (*patchIt)["line"].is_string()) {
                shot["action"] = (*patchIt)["line"];
            }
            if (patchIt->contains("label") && (*patchIt)["label"].is_string()) {
                const std::string trimmed = trimCopy((*patchIt)["label"].get<std::string>());
                if (!trimmed.empty()) {
                    shot["slug"] = trimmed;
                }
            }
            if (patchIt->contains("duration_seconds") && isFiniteNumber((*patchIt)["duration_seconds"])) {
                shot["duration_seconds"] = (*patchIt)["duration_seconds"];
            }
            if (patchIt->contains("entity_ids") && (*patchIt)["entity_ids"].is_array()) {
                shot["entity_ids"] = (*patchIt)["entity_ids"];
            }
            sanitizeShotModelRefsInPlace(shot);
        }
    }

    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execRemoveBeat(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto idIt = op.find("beatId");
    if (idIt == op.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeBeat.beatId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(idIt->get<std::string>(), collectBeatIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Beat");
    }
    const auto idx = findBeatIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Beat not found");
    }

    const std::string linkedShotId = getStringOr(inner["beats"][*idx], "shot_id");
    auto& beats = inner["beats"];
    beats.erase(beats.begin() + static_cast<std::ptrdiff_t>(*idx));

    OpExecResult res;
    if (!linkedShotId.empty()) {
        const auto shotIdx = findShotIndex(inner, linkedShotId);
        if (shotIdx.has_value() && !hasShotRenderedMedia(inner["shots"][*shotIdx])) {
            auto shotsVec = shotsArrayToVec(inner["shots"]);
            shotsVec.erase(shotsVec.begin() + static_cast<std::ptrdiff_t>(*shotIdx));
            OpError err;
            if (!applyStructuralRestamp(doc, wrapped, std::move(shotsVec), std::nullopt, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
                return makeOpError(std::move(err.code), std::move(err.message));
            }
        }
    }
    res.changed = true;
    return res;
}

OpExecResult execMoveBeat(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const auto idIt = op.find("beatId");
    const auto toIt = op.find("toIndex");
    if (idIt == op.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "moveBeat.beatId must be a non-empty string");
    }
    std::size_t toIdx = 0;
    if (toIt == op.end() || !isSafeNonNegativeIndex(*toIt, toIdx)) {
        return makeOpError("invalid_argument", "moveBeat.toIndex must be a non-negative 32-bit integer");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(idIt->get<std::string>(), collectBeatIds(inner));
    if (resolved.status != ResolveStatus::Found) {
        return makeResolveError(resolved.status, "Beat");
    }
    const auto from = findBeatIndex(inner, resolved.id);
    if (!from.has_value()) {
        return makeOpError("not_found", "Beat not found");
    }

    auto& beats = inner["beats"];
    const std::size_t clamped = std::min<std::size_t>(toIdx, beats.size() - 1U);
    OpExecResult res;
    if (*from == clamped) {
        res.changed = false;
        return res;
    }

    Ordered item = beats[*from];
    beats.erase(beats.begin() + static_cast<std::ptrdiff_t>(*from));
    beats.insert(beats.begin() + static_cast<std::ptrdiff_t>(clamped), std::move(item));

    std::vector<std::string> desiredShotOrder;
    for (const auto& beat : beats) {
        const std::string sid = getStringOr(beat, "shot_id");
        if (!sid.empty()) {
            desiredShotOrder.push_back(sid);
        }
    }
    if (desiredShotOrder.size() > 1U) {
        auto shotsVec = shotsArrayToVec(inner["shots"]);
        std::unordered_map<std::string, Ordered> shotById;
        for (const auto& s : shotsVec) {
            shotById.emplace(getStringOr(s, "id"), s);
        }
        std::unordered_set<std::string> desiredSet(desiredShotOrder.begin(), desiredShotOrder.end());
        std::vector<std::size_t> linkedSlots;
        for (std::size_t i = 0; i < shotsVec.size(); ++i) {
            if (desiredSet.find(getStringOr(shotsVec[i], "id")) != desiredSet.end()) {
                linkedSlots.push_back(i);
            }
        }
        std::vector<Ordered> orderedLinked;
        for (const auto& id : desiredShotOrder) {
            const auto found = shotById.find(id);
            if (found != shotById.end()) {
                orderedLinked.push_back(found->second);
            }
        }
        if (orderedLinked.size() == linkedSlots.size()) {
            std::vector<Ordered> proposed = shotsVec;
            for (std::size_t i = 0; i < linkedSlots.size(); ++i) {
                proposed[linkedSlots[i]] = orderedLinked[i];
            }
            if (scenesAreContiguous(proposed)) {
                OpError err;
                if (!applyStructuralRestamp(doc, wrapped, std::move(proposed), std::nullopt, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
                    return makeOpError(std::move(err.code), std::move(err.message));
                }
            }
        }
    }

    res.changed = true;
    return res;
}

// ── Entity / Character / Prop / Style Preset Ops (3) ────────────────────────

OpExecResult execSetEntityIds(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto idsIt = op.find("entityIds");
    if (idsIt == op.end() || !validateIdArray(*idsIt)) {
        return makeOpError("invalid_argument", "setEntityIds.entityIds must be an array of unique full ids");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const Ordered before = inner;

    std::unordered_set<std::string> kept;
    for (const auto& v : *idsIt) {
        kept.insert(v.get<std::string>());
    }
    std::unordered_set<std::string> removed;
    if (inner.contains("entityIds") && inner["entityIds"].is_array()) {
        for (const auto& v : inner["entityIds"]) {
            if (v.is_string() && kept.find(v.get<std::string>()) == kept.end()) {
                removed.insert(v.get<std::string>());
            }
        }
    }

    if (!removed.empty()) {
        for (auto& shot : inner["shots"]) {
            if (shot.contains("entity_ids") && shot["entity_ids"].is_array()) {
                Ordered filtered = Ordered::array();
                for (const auto& idVal : shot["entity_ids"]) {
                    if (!idVal.is_string() || removed.find(idVal.get<std::string>()) == removed.end()) {
                        filtered.push_back(idVal);
                    }
                }
                shot["entity_ids"] = std::move(filtered);
            }
        }
        if (inner.contains("beats") && inner["beats"].is_array()) {
            for (auto& beat : inner["beats"]) {
                if (beat.contains("entity_ids") && beat["entity_ids"].is_array()) {
                    Ordered filtered = Ordered::array();
                    for (const auto& idVal : beat["entity_ids"]) {
                        if (!idVal.is_string() || removed.find(idVal.get<std::string>()) == removed.end()) {
                            filtered.push_back(idVal);
                        }
                    }
                    beat["entity_ids"] = std::move(filtered);
                }
            }
        }
    }

    inner["entityIds"] = *idsIt;
    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execToggleShotEntity(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto sidIt = op.find("shotId");
    const auto eidIt = op.find("entityId");
    if (sidIt == op.end() || !sidIt->is_string() || trimCopy(sidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "toggleShotEntity.shotId must be a non-empty string");
    }
    if (eidIt == op.end() || !eidIt->is_string() || trimCopy(eidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "toggleShotEntity.entityId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const auto resolved = resolveIdDetailed(sidIt->get<std::string>(), collectShotIds(inner));
    if (resolved.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Shot id prefix is ambiguous");
    }
    if (resolved.status != ResolveStatus::Found) {
        return makeOpError("not_found", "Shot not found");
    }
    const auto idx = findShotIndex(inner, resolved.id);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Shot not found");
    }

    auto& shot = inner["shots"][*idx];
    const Ordered* currentIdsPtr = (op.contains("currentIds") && op["currentIds"].is_array())
                                         ? &op["currentIds"]
                                         : nullptr;
    const auto authorizedEntities = collectEntityIds(inner, &shot, currentIdsPtr);
    const std::string rawEntity = eidIt->get<std::string>();
    const auto resolvedEntity = resolveIdDetailed(rawEntity, authorizedEntities);
    if (resolvedEntity.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Entity id prefix is ambiguous: " + rawEntity);
    }
    std::string targetEntity;
    if (resolvedEntity.status == ResolveStatus::Found) {
        targetEntity = resolvedEntity.id;
    } else if (isLowerHexOfLength(rawEntity, 12U)) {
        return makeOpError("not_found", "Entity not found: " + rawEntity);
    } else {
        targetEntity = rawEntity;
    }

    Ordered base = Ordered::array();
    if (shot.contains("entity_ids") && shot["entity_ids"].is_array()) {
        base = shot["entity_ids"];
    } else if (currentIdsPtr != nullptr) {
        base = *currentIdsPtr;
    } else if (inner.contains("entityIds") && inner["entityIds"].is_array()) {
        base = inner["entityIds"];
    }

    Ordered next = Ordered::array();
    bool existed = false;
    for (const auto& idVal : base) {
        if (idVal.is_string() && idVal.get<std::string>() == targetEntity) {
            existed = true;
            continue;
        }
        next.push_back(idVal);
    }
    if (!existed) {
        next.push_back(targetEntity);
    }
    shot["entity_ids"] = next;

    Ordered beatPatch = Ordered::object();
    beatPatch["entity_ids"] = next;
    syncBeatsAfterShotPatch(inner, resolved.id, beatPatch);

    OpExecResult res;
    res.changed = true;
    return res;
}

OpExecResult execSetStylePreset(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto eidIt = op.find("entityId");
    const auto descIt = op.find("styleDescriptor");
    const auto repIt = op.find("replacedStyleEntityIds");
    if (eidIt == op.end() || !eidIt->is_string() || trimCopy(eidIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setStylePreset.entityId must be a non-empty string");
    }
    if (descIt == op.end() || !descIt->is_string()) {
        return makeOpError("invalid_argument", "setStylePreset.styleDescriptor must be a string");
    }
    if (repIt == op.end() || !repIt->is_array()) {
        return makeOpError("invalid_argument", "setStylePreset.replacedStyleEntityIds must be an array");
    }

    std::unordered_set<std::string> replaced;
    for (const auto& v : *repIt) {
        if (!v.is_string()) {
            return makeOpError("invalid_argument", "setStylePreset.replacedStyleEntityIds entries must be strings");
        }
        replaced.insert(v.get<std::string>());
    }
    const std::string entityId = eidIt->get<std::string>();
    replaced.insert(entityId);

    Ordered& inner = innerDocRef(doc, wrapped);
    const Ordered before = inner;

    Ordered nextBoardIds = Ordered::array();
    if (inner.contains("entityIds") && inner["entityIds"].is_array()) {
        for (const auto& v : inner["entityIds"]) {
            if (!v.is_string() || replaced.find(v.get<std::string>()) == replaced.end()) {
                nextBoardIds.push_back(v);
            }
        }
    }
    nextBoardIds.push_back(entityId);
    inner["entityIds"] = std::move(nextBoardIds);
    inner["style"] = *descIt;

    for (auto& shot : inner["shots"]) {
        if (shot.contains("entity_ids") && shot["entity_ids"].is_array()) {
            Ordered nextShotIds = Ordered::array();
            for (const auto& v : shot["entity_ids"]) {
                if (!v.is_string() || replaced.find(v.get<std::string>()) == replaced.end()) {
                    nextShotIds.push_back(v);
                }
            }
            nextShotIds.push_back(entityId);
            shot["entity_ids"] = std::move(nextShotIds);
        }
    }

    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

// ── One-Take & Scene-Clip Ops (4) ───────────────────────────────────────────

OpExecResult execSetOneTake(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto it = op.find("oneTake");
    if (it == op.end()) {
        return makeOpError("invalid_argument", "setOneTake requires oneTake");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const Ordered before = inner;
    if (it->is_null()) {
        inner.erase("one_take");
    } else if (it->is_object()) {
        inner["one_take"] = sanitizeOneTake(*it);
    } else {
        return makeOpError("invalid_argument", "setOneTake.oneTake must be object or null");
    }
    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execSetSceneClip(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto scIt = op.find("sceneClip");
    if (scIt == op.end() || !scIt->is_object() || trimCopy(getStringOr(*scIt, "id")).empty() ||
        !scIt->contains("shot_ids") || !(*scIt)["shot_ids"].is_array() || (*scIt)["shot_ids"].empty()) {
        return makeOpError("invalid_argument", "setSceneClip.sceneClip requires id and non-empty shot_ids");
    }

    Ordered sceneClip = sanitizeSceneClip(*scIt);
    const std::string newId = getStringOr(sceneClip, "id");
    std::unordered_set<std::string> taken;
    for (const auto& s : sceneClip["shot_ids"]) {
        if (s.is_string()) {
            taken.insert(s.get<std::string>());
        }
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    const Ordered before = inner;
    Ordered existing = (inner.contains("scene_clips") && inner["scene_clips"].is_array())
                           ? inner["scene_clips"]
                           : Ordered::array();

    Ordered next = Ordered::array();
    bool replaced = false;
    for (const auto& clip : existing) {
        if (getStringOr(clip, "id") == newId) {
            next.push_back(sceneClip);
            replaced = true;
            continue;
        }
        bool overlaps = false;
        if (clip.contains("shot_ids") && clip["shot_ids"].is_array()) {
            for (const auto& s : clip["shot_ids"]) {
                if (s.is_string() && taken.find(s.get<std::string>()) != taken.end()) {
                    overlaps = true;
                    break;
                }
            }
        }
        if (!overlaps) {
            next.push_back(clip);
            continue;
        }
        // Keep longest unbroken contiguous run of remaining shots (>= 2)
        std::vector<std::string> bestRun;
        std::vector<std::string> curRun;
        for (const auto& s : clip["shot_ids"]) {
            const std::string sid = s.is_string() ? s.get<std::string>() : "";
            if (!sid.empty() && taken.find(sid) == taken.end()) {
                curRun.push_back(sid);
            } else {
                if (curRun.size() > bestRun.size()) {
                    bestRun = curRun;
                }
                curRun.clear();
            }
        }
        if (curRun.size() > bestRun.size()) {
            bestRun = curRun;
        }
        if (bestRun.size() >= kSceneClipMinShots) {
            Ordered trimmed = clip;
            Ordered idsArr = Ordered::array();
            for (const auto& id : bestRun) {
                idsArr.push_back(id);
            }
            trimmed["shot_ids"] = std::move(idsArr);
            next.push_back(std::move(trimmed));
        }
    }
    if (!replaced) {
        next.push_back(std::move(sceneClip));
    }

    inner["scene_clips"] = std::move(next);
    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execRemoveSceneClip(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto idIt = op.find("sceneClipId");
    if (idIt == op.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "removeSceneClip.sceneClipId must be a non-empty string");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    if (!inner.contains("scene_clips") || !inner["scene_clips"].is_array()) {
        return makeOpError("not_found", "Scene clip not found");
    }
    const auto resolved = resolveIdDetailed(idIt->get<std::string>(), collectSceneClipIds(inner));
    if (resolved.status == ResolveStatus::Ambiguous) {
        return makeOpError("ambiguous_id", "Scene clip id prefix is ambiguous");
    }
    if (resolved.status != ResolveStatus::Found) {
        return makeOpError("not_found", "Scene clip not found");
    }
    auto& clips = inner["scene_clips"];
    for (std::size_t i = 0; i < clips.size(); ++i) {
        if (getStringOr(clips[i], "id") == resolved.id) {
            clips.erase(clips.begin() + static_cast<std::ptrdiff_t>(i));
            OpExecResult res;
            res.changed = true;
            return res;
        }
    }
    return makeOpError("not_found", "Scene clip not found");
}

OpExecResult execSetSceneClips(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto clipsIt = op.find("sceneClips");
    if (clipsIt == op.end() || !clipsIt->is_array()) {
        return makeOpError("invalid_argument", "setSceneClips.sceneClips must be an array");
    }
    std::string errMsg;
    if (!validateUniqueObjectIds(*clipsIt, "scene_clips", errMsg)) {
        return makeOpError("invalid_argument", errMsg);
    }
    Ordered sanitized = Ordered::array();
    for (const auto& c : *clipsIt) {
        sanitized.push_back(sanitizeSceneClip(c));
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    OpExecResult res;
    if (inner.contains("scene_clips") && inner["scene_clips"] == sanitized) {
        res.changed = false;
        return res;
    }
    inner["scene_clips"] = std::move(sanitized);
    res.changed = true;
    return res;
}

// ── Screenplay & Script-Link Ops (4) ────────────────────────────────────────

OpExecResult execSetScreenplay(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto spIt = op.find("screenplay");
    if (spIt == op.end() || !spIt->is_object() ||
        !spIt->contains("shots") || !(*spIt)["shots"].is_array()) {
        return makeOpError("invalid_argument", "setScreenplay.screenplay must be an object with a shots array");
    }

    Ordered screenplay = *spIt;
    for (auto& s : screenplay["shots"]) {
        sanitizeShotModelRefsInPlace(s);
    }

    const Ordered before = doc;
    const Ordered& prevInner = innerDocConstRef(before, wrapped);

    std::unordered_map<std::string, Ordered> currentShots;
    for (const auto& s : prevInner["shots"]) {
        currentShots.emplace(getStringOr(s, "id"), s);
    }

    Ordered mergedShots = Ordered::array();
    for (const auto& incoming : screenplay["shots"]) {
        const std::string sid = getStringOr(incoming, "id");
        const auto curIt = currentShots.find(sid);
        if (curIt == currentShots.end()) {
            Ordered clean = incoming;
            sanitizeShotModelRefsInPlace(clean);
            mergedShots.push_back(std::move(clean));
        } else {
            Ordered merged = curIt->second;
            for (const auto& [k, v] : incoming.items()) {
                merged[k] = v;
            }
            for (const char* liveKey : {"keyframe", "keyframe_versions", "clip", "clip_versions", "covered_by", "status"}) {
                if (curIt->second.contains(liveKey)) {
                    merged[liveKey] = curIt->second[liveKey];
                } else {
                    merged.erase(liveKey);
                }
            }
            sanitizeShotModelRefsInPlace(merged);
            mergedShots.push_back(std::move(merged));
        }
    }

    // Union entityIds from screenplay (or existing board) + every shot's entity_ids
    Ordered nextEntityIds = Ordered::array();
    std::unordered_set<std::string> seenEntities;
    auto pushEntity = [&](const Ordered& idVal) {
        if (idVal.is_string() && !idVal.get<std::string>().empty() &&
            seenEntities.insert(idVal.get<std::string>()).second) {
            nextEntityIds.push_back(idVal);
        }
    };
    if (screenplay.contains("entity_ids") && screenplay["entity_ids"].is_array()) {
        for (const auto& idVal : screenplay["entity_ids"]) {
            pushEntity(idVal);
        }
    } else if (prevInner.contains("entityIds") && prevInner["entityIds"].is_array()) {
        for (const auto& idVal : prevInner["entityIds"]) {
            pushEntity(idVal);
        }
    }
    for (const auto& shot : mergedShots) {
        if (shot.contains("entity_ids") && shot["entity_ids"].is_array()) {
            for (const auto& idVal : shot["entity_ids"]) {
                pushEntity(idVal);
            }
        }
    }

    // Apply updates on a staged copy and validate before mutating live doc.
    Ordered working = doc;
    if (wrapped && screenplay.contains("title") && screenplay["title"].is_string() &&
        !screenplay["title"].get<std::string>().empty()) {
        working["name"] = screenplay["title"];
    }

    Ordered& inner = innerDocRef(working, wrapped);
    if (screenplay.contains("aspect_ratio") && screenplay["aspect_ratio"].is_string()) {
        inner["aspectRatio"] = screenplay["aspect_ratio"];
    }
    if (screenplay.contains("style_bible") && screenplay["style_bible"].is_string()) {
        inner["style"] = screenplay["style_bible"];
    }
    if (screenplay.contains("brief") && screenplay["brief"].is_string()) {
        inner["brief"] = screenplay["brief"];
    } else if (trimCopy(getStringOr(inner, "brief")).empty() &&
               screenplay.contains("logline") && screenplay["logline"].is_string()) {
        inner["brief"] = screenplay["logline"];
    }

    inner["screenplay"] = std::move(screenplay);
    inner["shots"] = std::move(mergedShots);
    inner["entityIds"] = std::move(nextEntityIds);
    inner["setupDirectedFrom"] = nullptr;

    std::string errMsg;
    if (!normalizeStoryboardInnerDocumentInPlace(innerDocRef(working, wrapped), errMsg) ||
        !validateStoryboardInnerDocument(innerDocConstRef(working, wrapped), errMsg)) {
        return makeOpError("invalid_argument", std::move(errMsg));
    }

    OpExecResult res;
    res.changed = (working != before);
    if (res.changed) {
        doc = std::move(working);
    }
    return res;
}

OpExecResult execSetScriptLink(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto scIdIt = op.find("scriptId");
    const auto mapIt = op.find("lineIdsByShotId");
    const auto txtIt = op.find("textByLineId");
    if (scIdIt == op.end() || !scIdIt->is_string() || trimCopy(scIdIt->get<std::string>()).empty()) {
        return makeOpError("invalid_argument", "setScriptLink.scriptId must be a non-empty string");
    }
    if (mapIt == op.end() || !mapIt->is_object() || txtIt == op.end() || !txtIt->is_object()) {
        return makeOpError("invalid_argument", "setScriptLink requires lineIdsByShotId and textByLineId objects");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    if (!inner.contains("screenplay") || !inner["screenplay"].is_object()) {
        OpExecResult noop;
        noop.changed = false;
        return noop;
    }

    const Ordered before = inner;
    for (auto& shot : inner["shots"]) {
        const std::string sid = getStringOr(shot, "id");
        const auto entryIt = mapIt->find(sid);
        if (entryIt == mapIt->end() || !entryIt->is_array() || entryIt->empty()) {
            continue;
        }
        shot["script_line_ids"] = *entryIt;
        std::string joined;
        for (std::size_t i = 0; i < entryIt->size(); ++i) {
            if (i > 0U) {
                joined.push_back('\n');
            }
            if ((*entryIt)[i].is_string()) {
                joined += getStringOr(*txtIt, (*entryIt)[i].get<std::string>());
            }
        }
        shot["script_text_snapshot"] = std::move(joined);
        if (!shot.contains("duration_source") || shot["duration_source"].is_null()) {
            shot["duration_source"] = "audio";
        }
    }
    inner["screenplay"]["script_id"] = *scIdIt;
    inner["screenplay"]["shots"] = inner["shots"];

    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execReprojectScriptShots(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto patchesIt = op.find("shotPatches");
    if (patchesIt == op.end() || !patchesIt->is_array()) {
        return makeOpError("invalid_argument", "reprojectScriptShots.shotPatches must be an array");
    }
    Ordered& inner = innerDocRef(doc, wrapped);
    const Ordered before = inner;
    const auto allIds = collectShotIds(inner);

    std::vector<std::pair<std::size_t, const Ordered*>> resolvedPatches;
    resolvedPatches.reserve(patchesIt->size());
    for (const auto& entry : *patchesIt) {
        if (!entry.is_object()) {
            return makeOpError("invalid_argument", "reprojectScriptShots.shotPatches entries must be objects");
        }
        const std::string rawId = getStringOr(entry, "shotId");
        const auto resolved = resolveIdDetailed(rawId, allIds);
        if (resolved.status == ResolveStatus::Ambiguous) {
            return makeOpError("ambiguous_id", "Shot id prefix is ambiguous: " + rawId);
        }
        if (resolved.status != ResolveStatus::Found) {
            continue;
        }
        const auto idx = findShotIndex(inner, resolved.id);
        if (!idx.has_value()) {
            continue;
        }
        resolvedPatches.emplace_back(*idx, &entry);
    }

    for (const auto& [idx, entryPtr] : resolvedPatches) {
        const Ordered& entry = *entryPtr;
        auto& shot = inner["shots"][idx];
        for (const char* field : {"dialogue", "narration", "script_text_snapshot", "duration_seconds", "duration_source"}) {
            const auto fIt = entry.find(field);
            if (fIt == entry.end()) {
                continue;
            }
            if (fIt->is_null()) {
                shot.erase(field);
            } else {
                shot[field] = *fIt;
            }
        }
    }

    if (inner.contains("screenplay") && inner["screenplay"].is_object()) {
        inner["screenplay"]["shots"] = inner["shots"];
    }
    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

OpExecResult execClearScriptLink(Ordered& doc, bool wrapped) {
    Ordered& inner = innerDocRef(doc, wrapped);
    const Ordered before = inner;
    for (auto& shot : inner["shots"]) {
        shot.erase("script_line_ids");
        shot.erase("script_text_snapshot");
        shot.erase("duration_source");
    }
    if (inner.contains("screenplay") && inner["screenplay"].is_object()) {
        inner["screenplay"].erase("script_id");
        inner["screenplay"]["shots"] = inner["shots"];
    }
    OpExecResult res;
    res.changed = (inner != before);
    return res;
}

// ── Metadata, Text Edit & Replace Ops (3) ───────────────────────────────────

OpExecResult execSetBoardMeta(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t& mintOrdinal) {
    const Ordered before = doc;
    OpExecResult res;

    // Never retain an innerDocRef across envelope edits to `doc` or calls to
    // ensureMinimalScreenplay, as ordered_json may reallocate (ASTRA-DOC-CPP-1).
    for (const auto& [k, v] : op.items()) {
        if (k == "op") {
            continue;
        }
        if (k == "name") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "setBoardMeta.name must be a string");
            }
            doc["name"] = v;
        } else if (k == "timelineId") {
            if (!v.is_null() && !v.is_string()) {
                return makeOpError("invalid_argument", "setBoardMeta.timelineId must be string or null");
            }
            doc["timelineId"] = v;
        } else if (k == "brief" || k == "style" || k == "genre") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "setBoardMeta." + k + " must be a string");
            }
            innerDocRef(doc, wrapped)[k] = v;
        } else if (k == "aspectRatio") {
            if (!v.is_string() || trimCopy(v.get<std::string>()).empty()) {
                return makeOpError("invalid_argument", "setBoardMeta.aspectRatio must be a non-empty string");
            }
            innerDocRef(doc, wrapped)["aspectRatio"] = v;
        } else if (k == "look_preset_ids") {
            if (!v.is_array()) {
                return makeOpError("invalid_argument", "setBoardMeta.look_preset_ids must be an array");
            }
            innerDocRef(doc, wrapped)["look_preset_ids"] = v;
        } else if (k == "creative_context") {
            Ordered& inner = innerDocRef(doc, wrapped);
            if (v.is_null()) {
                inner.erase("creative_context");
            } else if (v.is_object()) {
                inner["creative_context"] = v;
            } else {
                return makeOpError("invalid_argument", "setBoardMeta.creative_context must be object or null");
            }
        } else if (k == "directorModel" || k == "imageModel" || k == "videoModel") {
            if (!v.is_null() && !v.is_object()) {
                return makeOpError("invalid_argument", "setBoardMeta." + k + " must be object or null");
            }
            innerDocRef(doc, wrapped)[k] = v;
        } else if (k == "setupStage") {
            if (!v.is_string() || !isValidSetupStage(v.get<std::string>())) {
                return makeOpError("invalid_argument", "setBoardMeta.setupStage is invalid");
            }
            innerDocRef(doc, wrapped)["setupStage"] = v;
        } else if (k == "setupShotCount") {
            std::int64_t count = 0;
            Ordered& inner = innerDocRef(doc, wrapped);
            if (v.is_null()) {
                inner.erase("setupShotCount");
            } else if (isSignedInt(v, count) && count > 0) {
                inner["setupShotCount"] = count;
            } else {
                return makeOpError("invalid_argument", "setBoardMeta.setupShotCount must be positive integer or null");
            }
        } else if (k == "setupDirectedFrom") {
            if (!v.is_null() && !v.is_string()) {
                return makeOpError("invalid_argument", "setBoardMeta.setupDirectedFrom must be string or null");
            }
            innerDocRef(doc, wrapped)["setupDirectedFrom"] = v;
        } else if (k == "importSource") {
            if (!v.is_null() && !v.is_object()) {
                return makeOpError("invalid_argument", "setBoardMeta.importSource must be object or null");
            }
            innerDocRef(doc, wrapped)["importSource"] = v;
        } else if (k == "production_review_fingerprint") {
            if (v.is_null()) {
                Ordered& inner = innerDocRef(doc, wrapped);
                if (inner.contains("screenplay") && inner["screenplay"].is_object()) {
                    inner["screenplay"].erase("production_review_fingerprint");
                }
            } else if (v.is_string()) {
                OpError err;
                if (!ensureMinimalScreenplay(doc, wrapped, idSeed, batchOpIndex, mintOrdinal, res.idMap, err)) {
                    return makeOpError(std::move(err.code), std::move(err.message));
                }
                innerDocRef(doc, wrapped)["screenplay"]["production_review_fingerprint"] = v;
            } else {
                return makeOpError("invalid_argument", "setBoardMeta.production_review_fingerprint must be string or null");
            }
        } else {
            return makeOpError("invalid_argument", "Unsupported setBoardMeta field: " + k);
        }
    }

    res.changed = (doc != before);
    return res;
}

OpExecResult execApplyTextEdit(Ordered& doc, bool wrapped, const Ordered& op) {
    for (const char* req : {"screenplay", "shots", "brief", "style", "entityIds", "aspectRatio", "genre"}) {
        if (!op.contains(req)) {
            return makeOpError("invalid_argument", std::string("applyTextEdit missing required field: ") + req);
        }
    }
    if (!op["shots"].is_array() || !op["brief"].is_string() || !op["style"].is_string() ||
        !op["entityIds"].is_array() || !op["aspectRatio"].is_string() || !op["genre"].is_string() ||
        (!op["screenplay"].is_null() && !op["screenplay"].is_object())) {
        return makeOpError("invalid_argument", "applyTextEdit has invalid field types");
    }

    if (op.contains("look_preset_ids") && !op["look_preset_ids"].is_array()) {
        return makeOpError("invalid_argument", "applyTextEdit.look_preset_ids must be an array");
    }

    Ordered& inner = innerDocRef(doc, wrapped);
    Ordered workingInner = inner;
    workingInner["screenplay"] = op["screenplay"];
    workingInner["shots"] = op["shots"];
    workingInner["brief"] = op["brief"];
    workingInner["style"] = op["style"];
    workingInner["entityIds"] = op["entityIds"];
    workingInner["aspectRatio"] = op["aspectRatio"];
    workingInner["genre"] = op["genre"];
    if (op.contains("look_preset_ids")) {
        workingInner["look_preset_ids"] = op["look_preset_ids"];
    }

    std::string errMsg;
    if (!normalizeStoryboardInnerDocumentInPlace(workingInner, errMsg) ||
        !validateStoryboardInnerDocument(workingInner, errMsg)) {
        return makeOpError("invalid_argument", std::move(errMsg));
    }

    OpExecResult res;
    res.changed = (workingInner != inner);
    if (res.changed) {
        inner = std::move(workingInner);
    }
    return res;
}

OpExecResult execReplaceStoryboard(Ordered& doc, bool wrapped, const Ordered& op) {
    const auto docIt = op.find("document");
    if (docIt == op.end() || !docIt->is_object()) {
        return makeOpError("invalid_argument", "replaceStoryboard.document must be an object");
    }
    Ordered nextInner = *docIt;
    std::string errMsg;
    if (!normalizeStoryboardInnerDocumentInPlace(nextInner, errMsg) ||
        !validateStoryboardInnerDocument(nextInner, errMsg)) {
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
            return makeOpError("invalid_argument", "replaceStoryboard.name must be a string");
        }
        doc["name"] = *nameIt;
    }
    const auto tlIt = op.find("timelineId");
    if (tlIt != op.end()) {
        if (!tlIt->is_null() && !tlIt->is_string()) {
            return makeOpError("invalid_argument", "replaceStoryboard.timelineId must be string or null");
        }
        doc["timelineId"] = *tlIt;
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
        return makeOpError("invalid_argument", "Storyboard operation must be a JSON object");
    }
    const std::string opName = getStringOr(op, "op");
    if (opName.empty()) {
        return makeOpError("invalid_argument", "Storyboard operation requires a non-empty op discriminator");
    }
    std::uint64_t mintOrdinal = 0;

    if (opName == "addShot") {
        return execAddShot(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "insertShot") {
        return execInsertShot(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "duplicateShot") {
        return execDuplicateShot(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "removeShot") {
        return execRemoveShot(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "removeShots") {
        return execRemoveShots(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "moveShot") {
        return execMoveShot(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "nudgeShot") {
        return execNudgeShot(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "reorderShots") {
        return execReorderShots(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "upsertShot") {
        return execUpsertShot(doc, wrapped, op);
    }
    if (opName == "patchShotField") {
        return execPatchShotField(doc, wrapped, op);
    }
    if (opName == "updateShot") {
        return execUpdateShot(doc, wrapped, op);
    }
    if (opName == "applyShotDraft") {
        return execApplyShotDraft(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "setShotStatus") {
        return execSetShotStatus(doc, wrapped, op);
    }
    if (opName == "assignShotMedia") {
        return execAssignShotMedia(doc, wrapped, op);
    }
    if (opName == "setShotKeyframe") {
        return execSetShotKeyframe(doc, wrapped, op);
    }
    if (opName == "setShotClip") {
        return execSetShotClip(doc, wrapped, op);
    }
    if (opName == "appendShotKeyframeVersion") {
        return execAppendShotKeyframeVersion(doc, wrapped, op);
    }
    if (opName == "appendShotClipVersion") {
        return execAppendShotClipVersion(doc, wrapped, op);
    }
    if (opName == "acceptShotKeyframeVersion") {
        return execAcceptShotKeyframeVersion(doc, wrapped, op);
    }
    if (opName == "acceptShotClipVersion") {
        return execAcceptShotClipVersion(doc, wrapped, op);
    }
    if (opName == "removeShotVersion") {
        return execRemoveShotVersion(doc, wrapped, op);
    }
    if (opName == "setShotClipEdits") {
        return execSetShotClipEdits(doc, wrapped, op);
    }
    if (opName == "setShotTakeNotes") {
        return execSetShotTakeNotes(doc, wrapped, op);
    }
    if (opName == "createScene") {
        return execCreateScene(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "updateScene") {
        return execUpdateScene(doc, wrapped, op);
    }
    if (opName == "mergeSceneIntoPrevious") {
        return execMergeSceneIntoPrevious(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "setBeats") {
        return execSetBeats(doc, wrapped, op);
    }
    if (opName == "addBeat") {
        return execAddBeat(doc, wrapped, op);
    }
    if (opName == "updateBeat") {
        return execUpdateBeat(doc, wrapped, op);
    }
    if (opName == "removeBeat") {
        return execRemoveBeat(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "moveBeat") {
        return execMoveBeat(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "setEntityIds") {
        return execSetEntityIds(doc, wrapped, op);
    }
    if (opName == "toggleShotEntity") {
        return execToggleShotEntity(doc, wrapped, op);
    }
    if (opName == "setStylePreset") {
        return execSetStylePreset(doc, wrapped, op);
    }
    if (opName == "setOneTake") {
        return execSetOneTake(doc, wrapped, op);
    }
    if (opName == "setSceneClip") {
        return execSetSceneClip(doc, wrapped, op);
    }
    if (opName == "removeSceneClip") {
        return execRemoveSceneClip(doc, wrapped, op);
    }
    if (opName == "setSceneClips") {
        return execSetSceneClips(doc, wrapped, op);
    }
    if (opName == "setScreenplay") {
        return execSetScreenplay(doc, wrapped, op);
    }
    if (opName == "setScriptLink") {
        return execSetScriptLink(doc, wrapped, op);
    }
    if (opName == "reprojectScriptShots") {
        return execReprojectScriptShots(doc, wrapped, op);
    }
    if (opName == "clearScriptLink") {
        return execClearScriptLink(doc, wrapped);
    }
    if (opName == "setBoardMeta") {
        return execSetBoardMeta(doc, wrapped, op, idSeed, batchOpIndex, mintOrdinal);
    }
    if (opName == "applyTextEdit") {
        return execApplyTextEdit(doc, wrapped, op);
    }
    if (opName == "replaceStoryboard") {
        return execReplaceStoryboard(doc, wrapped, op);
    }
    return makeOpError("unsupported_op", "Unsupported storyboard op: " + opName);
}

} // namespace

// ── StoryboardDocumentCore public methods ───────────────────────────────────

StoryboardDocumentCore::StoryboardDocumentCore()
    : doc_(makeDefaultDocument()), wrapped_(false), revision_(0) {}

Ordered StoryboardDocumentCore::makeDefaultDocument() {
    Ordered doc = Ordered::object();
    doc["screenplay"] = nullptr;
    doc["shots"] = Ordered::array();
    doc["brief"] = "";
    doc["style"] = "";
    doc["entityIds"] = Ordered::array();
    doc["aspectRatio"] = "16:9";
    doc["setupStage"] = "done";
    doc["genre"] = "";
    doc["directorModel"] = nullptr;
    doc["imageModel"] = nullptr;
    doc["videoModel"] = nullptr;
    return doc;
}

StoryboardOpOutcome StoryboardDocumentCore::init(std::string_view initialJson) {
    return initWithOptions(initialJson, true, {});
}

StoryboardOpOutcome StoryboardDocumentCore::initWithOptions(
    std::string_view initialJson,
    bool includeDocument,
    const BeforeCommitFn& beforeCommit) {
    Ordered nextDoc;
    bool nextWrapped = false;

    if (initialJson.empty()) {
        nextDoc = makeDefaultDocument();
        nextWrapped = false;
    } else {
        std::string parseErr;
        if (!savejson::parseStrict(initialJson, nextDoc, parseErr)) {
            return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
        }
        if (!nextDoc.is_object()) {
            return makeOutcomeError("invalid_document", "Storyboard initialJson must be a JSON object", revision_);
        }

        nextWrapped = !(nextDoc.contains("shots") && nextDoc["shots"].is_array());
        if (nextWrapped) {
            const auto docIt = nextDoc.find("document");
            if (docIt == nextDoc.end() || !docIt->is_object()) {
                return makeOutcomeError("invalid_document", "Wrapped storyboard resource requires a document object", revision_);
            }
            std::string errMsg;
            if (!normalizeStoryboardInnerDocumentInPlace(*docIt, errMsg) ||
                !validateStoryboardInnerDocument(*docIt, errMsg)) {
                return makeOutcomeError("invalid_document", errMsg, revision_);
            }
        } else {
            std::string errMsg;
            if (!normalizeStoryboardInnerDocumentInPlace(nextDoc, errMsg) ||
                !validateStoryboardInnerDocument(nextDoc, errMsg)) {
                return makeOutcomeError("invalid_document", errMsg, revision_);
            }
        }
    }

    // Prepare outcome and optional serialized output BEFORE swapping live state (ASTRA-DOC-CPP-6).
    StoryboardOpOutcome out;
    out.ok = true;
    out.changed = true;
    out.revision = 0;
    out.document = includeDocument ? nextDoc : Ordered::object();
    out.delta = Ordered::object();
    out.inverseDelta = Ordered::object();
    out.idMap = Ordered::object();
    if (beforeCommit) {
        beforeCommit(out);
    }

    doc_.swap(nextDoc);
    wrapped_ = nextWrapped;
    revision_ = 0;
    return out;
}

StoryboardOpOutcome StoryboardDocumentCore::applyOp(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    return applyOpWithOptions(opJson, idSeed, batchOpIndex, true, {});
}

StoryboardOpOutcome StoryboardDocumentCore::applyOpWithOptions(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    bool includeDocument,
    const BeforeCommitFn& beforeCommit) {
    Ordered op;
    std::string parseErr;
    if (!savejson::parseStrict(opJson, op, parseErr)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }

    Ordered working = doc_;
    OpExecResult res = executeSingleOp(working, wrapped_, op, idSeed, batchOpIndex);
    if (!res.ok) {
        return makeOutcomeError(std::move(res.error.code), std::move(res.error.message), revision_);
    }

    Ordered delta = Ordered::object();
    Ordered inverseDelta = Ordered::object();
    std::int64_t nextRevision = revision_;
    if (res.changed) {
        if (!savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
            return makeOutcomeError("invalid_argument", "Resulting document exceeds maximum JSON nesting depth", revision_);
        }
        if (revision_ == std::numeric_limits<std::int64_t>::max()) {
            return makeOutcomeError("revision_overflow", "Storyboard revision overflow", revision_);
        }
        delta = computeStoryboardDelta(doc_, working, wrapped_);
        inverseDelta = computeStoryboardDelta(working, doc_, wrapped_);
        nextRevision = revision_ + 1;
    }

    // Prepare outcome and optional serialized output BEFORE swapping live state (ASTRA-DOC-CPP-6).
    StoryboardOpOutcome out;
    out.ok = true;
    out.changed = res.changed;
    out.revision = nextRevision;
    out.document = includeDocument ? (res.changed ? working : doc_) : Ordered::object();
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(res.idMap);
    if (beforeCommit) {
        beforeCommit(out);
    }

    if (res.changed) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    return out;
}

StoryboardOpOutcome StoryboardDocumentCore::applyBatch(
    std::string_view opsJson,
    std::string_view idSeed) {
    return applyBatchWithOptions(opsJson, idSeed, true, {});
}

StoryboardOpOutcome StoryboardDocumentCore::applyBatchWithOptions(
    std::string_view opsJson,
    std::string_view idSeed,
    bool includeDocument,
    const BeforeCommitFn& beforeCommit) {
    Ordered ops;
    std::string parseErr;
    if (!savejson::parseStrict(opsJson, ops, parseErr)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }
    if (!ops.is_array()) {
        return makeOutcomeError("invalid_argument", "Storyboard applyBatch requires a JSON array of ops", revision_);
    }
    if (ops.empty() || ops.size() > kMaxStoryboardBatchOps) {
        return makeOutcomeError("invalid_argument", "Storyboard applyBatch requires between 1 and 64 ops", revision_);
    }

    Ordered working = doc_;
    bool anyChanged = false;
    Ordered mergedIdMap = Ordered::object();

    for (std::size_t i = 0; i < ops.size(); ++i) {
        OpExecResult res = executeSingleOp(working, wrapped_, ops[i], idSeed, static_cast<std::uint64_t>(i));
        if (!res.ok) {
            return makeOutcomeError(std::move(res.error.code), std::move(res.error.message), revision_, i);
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
            return makeOutcomeError("invalid_argument", "Resulting document exceeds maximum JSON nesting depth", revision_);
        }
        if (revision_ == std::numeric_limits<std::int64_t>::max()) {
            return makeOutcomeError("revision_overflow", "Storyboard revision overflow", revision_);
        }
        delta = computeStoryboardDelta(doc_, working, wrapped_);
        inverseDelta = computeStoryboardDelta(working, doc_, wrapped_);
        nextRevision = revision_ + 1;
    }

    // Prepare outcome and optional serialized output BEFORE swapping live state (ASTRA-DOC-CPP-6).
    StoryboardOpOutcome out;
    out.ok = true;
    out.changed = netChanged;
    out.revision = nextRevision;
    out.document = includeDocument ? (netChanged ? working : doc_) : Ordered::object();
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(mergedIdMap);
    if (beforeCommit) {
        beforeCommit(out);
    }

    if (netChanged) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    return out;
}

StoryboardApplyDeltaOutcome StoryboardDocumentCore::applyDelta(std::string_view deltaJson) {
    return applyDeltaWithOptions(deltaJson, true, {});
}

StoryboardApplyDeltaOutcome StoryboardDocumentCore::applyDeltaWithOptions(
    std::string_view deltaJson,
    bool includeDocument,
    const BeforeDeltaCommitFn& beforeCommit) {
    StoryboardApplyDeltaOutcome out;
    Ordered delta;
    std::string parseErr;
    if (!savejson::parseStrict(deltaJson, delta, parseErr)) {
        out.errorCode = "invalid_json";
        out.errorMessage = std::move(parseErr);
        out.revision = revision_;
        return out;
    }
    if (!delta.is_object()) {
        out.errorCode = "invalid_argument";
        out.errorMessage = "Storyboard delta must be a JSON object";
        out.revision = revision_;
        return out;
    }
    if (delta.empty()) {
        out.ok = true;
        out.changed = false;
        out.revision = revision_;
        out.document = includeDocument ? doc_ : Ordered::object();
        out.inverseDelta = Ordered::object();
        if (beforeCommit) {
            beforeCommit(out);
        }
        return out;
    }
    if (getStringOr(delta, "kind") != "storyboard") {
        out.errorCode = "invalid_argument";
        out.errorMessage = "Storyboard delta requires kind == 'storyboard'";
        out.revision = revision_;
        return out;
    }

    Ordered working = doc_;
    const Ordered emptyArr = Ordered::array();
    std::string errMsg;

    // 1. Shots delta
    const auto shotsDeltaIt = delta.find("shots");
    if (shotsDeltaIt != delta.end()) {
        if (!shotsDeltaIt->is_object()) {
            out.errorCode = "invalid_delta";
            out.errorMessage = "Storyboard delta shots must be an object";
            out.revision = revision_;
            return out;
        }
        IndexedRows shotsIdx;
        if (!indexSimpleRowsChecked(innerDocConstRef(working, wrapped_).at("shots"), shotsIdx, "shots", errMsg)) {
            out.errorCode = "invalid_document";
            out.errorMessage = std::move(errMsg);
            out.revision = revision_;
            return out;
        }
        Ordered normalizedShotsDelta = Ordered::object();
        if (shotsDeltaIt->contains("removed")) {
            normalizedShotsDelta["removed"] = (*shotsDeltaIt)["removed"];
        }
        if (shotsDeltaIt->contains("fields")) {
            normalizedShotsDelta["fields"] = (*shotsDeltaIt)["fields"];
        }
        if (shotsDeltaIt->contains("orderIds")) {
            normalizedShotsDelta["order"] = (*shotsDeltaIt)["orderIds"];
        }
        if (!applyRowDeltaToIndexedChecked(shotsIdx, normalizedShotsDelta, "shots", errMsg)) {
            out.errorCode = "invalid_delta";
            out.errorMessage = std::move(errMsg);
            out.revision = revision_;
            return out;
        }

        // Strict legacy `{ order: [{at, id}] }` handling when `orderIds` is absent
        if (!shotsDeltaIt->contains("orderIds") && shotsDeltaIt->contains("order")) {
            const Ordered& legacyOrder = (*shotsDeltaIt)["order"];
            if (!legacyOrder.is_array()) {
                out.errorCode = "invalid_delta";
                out.errorMessage = "shots.order must be an array";
                out.revision = revision_;
                return out;
            }
            std::vector<std::string> displaced = shotsIdx.ids;
            std::unordered_set<std::size_t> usedPositions;
            std::unordered_set<std::string> placedIds;
            for (const auto& entry : legacyOrder) {
                if (!entry.is_object()) {
                    out.errorCode = "invalid_delta";
                    out.errorMessage = "shots.order entries must be objects";
                    out.revision = revision_;
                    return out;
                }
                const auto idIt = entry.find("id");
                const auto atIt = entry.find("at");
                std::size_t at = 0;
                if (idIt == entry.end() || !idIt->is_string() || trimCopy(idIt->get<std::string>()).empty() ||
                    atIt == entry.end() || !isSafeNonNegativeIndex(*atIt, at)) {
                    out.errorCode = "invalid_delta";
                    out.errorMessage = "shots.order entry requires a non-empty id and non-negative 32-bit integer at";
                    out.revision = revision_;
                    return out;
                }
                const std::string id = idIt->get<std::string>();
                if (at >= displaced.size()) {
                    out.errorCode = "invalid_delta";
                    out.errorMessage = "shots.order index out of range";
                    out.revision = revision_;
                    return out;
                }
                if (shotsIdx.byId.find(id) == shotsIdx.byId.end()) {
                    out.errorCode = "invalid_delta";
                    out.errorMessage = "shots.order references unknown shot id: " + id;
                    out.revision = revision_;
                    return out;
                }
                if (!usedPositions.insert(at).second || !placedIds.insert(id).second) {
                    out.errorCode = "invalid_delta";
                    out.errorMessage = "shots.order contains duplicate position or shot id";
                    out.revision = revision_;
                    return out;
                }
                displaced[at] = id;
            }
            if (!validateExactPermutation(displaced, shotsIdx.byId, "shots", errMsg)) {
                out.errorCode = "invalid_delta";
                out.errorMessage = std::move(errMsg);
                out.revision = revision_;
                return out;
            }
            shotsIdx.ids = std::move(displaced);
        }

        Ordered rebuiltShots = Ordered::array();
        for (const auto& id : shotsIdx.ids) {
            const auto rowIt = shotsIdx.byId.find(id);
            if (rowIt != shotsIdx.byId.end()) {
                rebuiltShots.push_back(rebuildRowWithId(id, rowIt->second));
            }
        }
        innerDocRef(working, wrapped_)["shots"] = std::move(rebuiltShots);
    }

    // 2. Screenplay + scenes delta
    const auto spDeltaIt = delta.find("screenplay");
    if (spDeltaIt != delta.end() && spDeltaIt->is_object()) {
        Ordered& inner = innerDocRef(working, wrapped_);
        const auto presIt = spDeltaIt->find("present");
        if (presIt != spDeltaIt->end() && presIt->is_boolean() && !presIt->get<bool>()) {
            inner["screenplay"] = nullptr;
        } else {
            if (!inner.contains("screenplay") || !inner["screenplay"].is_object()) {
                inner["screenplay"] = Ordered::object();
            }
            auto& sp = inner["screenplay"];
            const auto setIt = spDeltaIt->find("set");
            if (setIt != spDeltaIt->end() && setIt->is_object()) {
                for (const auto& [k, v] : setIt->items()) {
                    sp[k] = v;
                }
            }
            const auto unsetIt = spDeltaIt->find("unset");
            if (unsetIt != spDeltaIt->end() && unsetIt->is_array()) {
                for (const auto& kVal : *unsetIt) {
                    if (kVal.is_string()) {
                        sp.erase(kVal.get<std::string>());
                    }
                }
            }
        }
    }

    const auto scenesDeltaIt = delta.find("scenes");
    if (scenesDeltaIt != delta.end()) {
        if (!scenesDeltaIt->is_object()) {
            out.errorCode = "invalid_delta";
            out.errorMessage = "Storyboard delta scenes must be an object";
            out.revision = revision_;
            return out;
        }
        Ordered& inner = innerDocRef(working, wrapped_);
        if (inner.contains("screenplay") && inner["screenplay"].is_object()) {
            auto& sp = inner["screenplay"];
            const bool hadScenes = sp.contains("scenes") && sp["scenes"].is_array();
            bool nextHasScenes = hadScenes;
            const auto presIt = scenesDeltaIt->find("present");
            if (presIt != scenesDeltaIt->end() && presIt->is_boolean()) {
                nextHasScenes = presIt->get<bool>();
            }
            IndexedRows scIdx;
            if (!indexSimpleRowsChecked(hadScenes ? sp["scenes"] : emptyArr, scIdx, "scenes", errMsg)) {
                out.errorCode = "invalid_document";
                out.errorMessage = std::move(errMsg);
                out.revision = revision_;
                return out;
            }
            Ordered normalizedScenesDelta = *scenesDeltaIt;
            if (!normalizedScenesDelta.contains("order") && normalizedScenesDelta.contains("orderIds")) {
                normalizedScenesDelta["order"] = normalizedScenesDelta["orderIds"];
            }
            if (!applyRowDeltaToIndexedChecked(scIdx, normalizedScenesDelta, "scenes", errMsg)) {
                out.errorCode = "invalid_delta";
                out.errorMessage = std::move(errMsg);
                out.revision = revision_;
                return out;
            }
            if (nextHasScenes) {
                Ordered rebuiltScenes = Ordered::array();
                for (const auto& id : scIdx.ids) {
                    const auto rowIt = scIdx.byId.find(id);
                    if (rowIt != scIdx.byId.end()) {
                        rebuiltScenes.push_back(rebuildRowWithId(id, rowIt->second));
                    }
                }
                sp["scenes"] = std::move(rebuiltScenes);
            } else {
                sp.erase("scenes");
            }
        }
    }

    // 3. Beats delta
    const auto beatsDeltaIt = delta.find("beats");
    if (beatsDeltaIt != delta.end()) {
        if (!beatsDeltaIt->is_object()) {
            out.errorCode = "invalid_delta";
            out.errorMessage = "Storyboard delta beats must be an object";
            out.revision = revision_;
            return out;
        }
        Ordered& inner = innerDocRef(working, wrapped_);
        const bool hadBeats = inner.contains("beats") && inner["beats"].is_array();
        bool nextHasBeats = hadBeats;
        const auto presIt = beatsDeltaIt->find("present");
        if (presIt != beatsDeltaIt->end() && presIt->is_boolean()) {
            nextHasBeats = presIt->get<bool>();
        }
        IndexedRows beatsIdx;
        if (!indexSimpleRowsChecked(hadBeats ? inner["beats"] : emptyArr, beatsIdx, "beats", errMsg)) {
            out.errorCode = "invalid_document";
            out.errorMessage = std::move(errMsg);
            out.revision = revision_;
            return out;
        }
        if (!applyRowDeltaToIndexedChecked(beatsIdx, *beatsDeltaIt, "beats", errMsg)) {
            out.errorCode = "invalid_delta";
            out.errorMessage = std::move(errMsg);
            out.revision = revision_;
            return out;
        }
        if (nextHasBeats) {
            Ordered rebuiltBeats = Ordered::array();
            for (const auto& id : beatsIdx.ids) {
                const auto rowIt = beatsIdx.byId.find(id);
                if (rowIt != beatsIdx.byId.end()) {
                    rebuiltBeats.push_back(rebuildRowWithId(id, rowIt->second));
                }
            }
            inner["beats"] = std::move(rebuiltBeats);
        } else {
            inner.erase("beats");
        }
    }

    // 4. Scene clips delta
    const auto clipsDeltaIt = delta.find("sceneClips");
    if (clipsDeltaIt != delta.end()) {
        if (!clipsDeltaIt->is_object()) {
            out.errorCode = "invalid_delta";
            out.errorMessage = "Storyboard delta sceneClips must be an object";
            out.revision = revision_;
            return out;
        }
        Ordered& inner = innerDocRef(working, wrapped_);
        const bool hadClips = inner.contains("scene_clips") && inner["scene_clips"].is_array();
        bool nextHasClips = hadClips;
        const auto presIt = clipsDeltaIt->find("present");
        if (presIt != clipsDeltaIt->end() && presIt->is_boolean()) {
            nextHasClips = presIt->get<bool>();
        }
        IndexedRows clipsIdx;
        if (!indexSimpleRowsChecked(hadClips ? inner["scene_clips"] : emptyArr, clipsIdx, "scene_clips", errMsg)) {
            out.errorCode = "invalid_document";
            out.errorMessage = std::move(errMsg);
            out.revision = revision_;
            return out;
        }
        if (!applyRowDeltaToIndexedChecked(clipsIdx, *clipsDeltaIt, "scene_clips", errMsg)) {
            out.errorCode = "invalid_delta";
            out.errorMessage = std::move(errMsg);
            out.revision = revision_;
            return out;
        }
        if (nextHasClips) {
            Ordered rebuiltClips = Ordered::array();
            for (const auto& id : clipsIdx.ids) {
                const auto rowIt = clipsIdx.byId.find(id);
                if (rowIt != clipsIdx.byId.end()) {
                    rebuiltClips.push_back(rebuildRowWithId(id, rowIt->second));
                }
            }
            inner["scene_clips"] = std::move(rebuiltClips);
        } else {
            inner.erase("scene_clips");
        }
    }

    // 5. Meta delta — never retain an inner reference across envelope mutations (ASTRA-DOC-CPP-1).
    const auto metaIt = delta.find("meta");
    if (metaIt != delta.end() && metaIt->is_object()) {
        const auto setIt = metaIt->find("set");
        if (setIt != metaIt->end() && setIt->is_object()) {
            for (const auto& [k, v] : setIt->items()) {
                if (wrapped_ && isEnvelopeKey(k)) {
                    working[k] = v;
                } else {
                    innerDocRef(working, wrapped_)[k] = v;
                }
            }
        }
        const auto unsetIt = metaIt->find("unset");
        if (unsetIt != metaIt->end() && unsetIt->is_array()) {
            for (const auto& kVal : *unsetIt) {
                if (!kVal.is_string()) {
                    continue;
                }
                const std::string key = kVal.get<std::string>();
                if (wrapped_ && isEnvelopeKey(key)) {
                    working.erase(key);
                } else {
                    innerDocRef(working, wrapped_).erase(key);
                }
            }
        }
    }

    // Validate complete staged document before committing (ASTRA-DOC-CPP-18).
    if (!normalizeStoryboardInnerDocumentInPlace(innerDocRef(working, wrapped_), errMsg) ||
        !validateStoryboardInnerDocument(innerDocConstRef(working, wrapped_), errMsg)) {
        out.errorCode = "invalid_delta";
        out.errorMessage = std::move(errMsg);
        out.revision = revision_;
        return out;
    }
    if (!savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
        out.errorCode = "invalid_delta";
        out.errorMessage = "Resulting document exceeds maximum JSON nesting depth";
        out.revision = revision_;
        return out;
    }

    const bool changed = (working != doc_);
    Ordered inverseDelta = Ordered::object();
    std::int64_t nextRevision = revision_;
    if (changed) {
        if (revision_ == std::numeric_limits<std::int64_t>::max()) {
            out.errorCode = "revision_overflow";
            out.errorMessage = "Storyboard revision overflow";
            out.revision = revision_;
            return out;
        }
        inverseDelta = computeStoryboardDelta(working, doc_, wrapped_);
        nextRevision = revision_ + 1;
    }

    // Prepare outcome and optional serialized output BEFORE swapping live state (ASTRA-DOC-CPP-6).
    out.ok = true;
    out.changed = changed;
    out.revision = nextRevision;
    out.document = includeDocument ? (changed ? working : doc_) : Ordered::object();
    out.inverseDelta = std::move(inverseDelta);
    if (beforeCommit) {
        beforeCommit(out);
    }

    if (changed) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    return out;
}

std::string StoryboardDocumentCore::getSnapshot(int indent) const {
    return savejson::stringifyExact(doc_, indent);
}

} // namespace nodetool::document_cores::storyboard
