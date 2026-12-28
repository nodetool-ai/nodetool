#include "timeline_core.h"

#include "common/id_seed.h"

#include <algorithm>
#include <array>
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

namespace nodetool::document_cores::timeline {

namespace {

namespace savejson = nodetool::document_cores::savejson;
using Ordered = savejson::Ordered;

constexpr double kTouchMs = 1.0;
constexpr double kMinNeighbourMs = 1.0;
constexpr double kSourceBoundToleranceMs = 0.000001;
constexpr double kRateStretchMinSpeed = 0.1;
constexpr double kRateStretchMaxSpeed = 20.0;
constexpr double kDefaultTransitionMs = 500.0;
constexpr double kDefaultFadeMs = 500.0;
constexpr double kDefaultTextDurationMs = 3000.0;
constexpr double kDefaultFps = 30.0;
constexpr double kDefaultBpm = 120.0;
constexpr double kTicksPerBeat = 960.0;
constexpr double kDefaultTextFontSizePx = 96.0;
constexpr double kDuplicateGapMs = 1000.0;
constexpr double kMinSafeJsInt = -9007199254740991.0;
constexpr double kMaxSafeJsInt = 9007199254740991.0;
constexpr std::int64_t kMaxSafeIndex = std::numeric_limits<std::int32_t>::max();

OpExecResult makeOpError(std::string code, std::string message) {
    OpExecResult res;
    res.ok = false;
    res.changed = false;
    res.errorCode = std::move(code);
    res.errorMessage = std::move(message);
    return res;
}

TimelineOpOutcome makeOutcomeError(
    std::string code,
    std::string message,
    std::int64_t revision,
    std::optional<std::size_t> failedIndex = std::nullopt) {
    TimelineOpOutcome out;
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

struct MintContext {
    std::string_view idSeed;
    std::uint64_t batchOpIndex = 0;
    std::uint64_t ordinal = 0;
    Ordered idMap = Ordered::object();

    std::string nextId(std::string_view mapKey = {}) {
        std::string id = mintDeterministicId(idSeed, batchOpIndex, ordinal++);
        if (!mapKey.empty()) {
            idMap[std::string(mapKey)] = id;
        }
        return id;
    }
};

// ── Primitive JSON Helpers ──────────────────────────────────────────────────

bool isFiniteNumber(const Ordered& val) {
    return val.is_number() && std::isfinite(val.get<double>());
}

bool isNonNegativeNumber(const Ordered& val) {
    return isFiniteNumber(val) && val.get<double>() >= 0.0;
}

bool isPositiveNumber(const Ordered& val) {
    return isFiniteNumber(val) && val.get<double>() > 0.0;
}

bool doubleToInt64Checked(double d, std::int64_t& out) noexcept {
    if (!std::isfinite(d) || d < kMinSafeJsInt || d > kMaxSafeJsInt) {
        return false;
    }
    const double rounded = std::round(d);
    if (!std::isfinite(rounded) || rounded < kMinSafeJsInt || rounded > kMaxSafeJsInt) {
        return false;
    }
    out = static_cast<std::int64_t>(rounded);
    return true;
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
            d >= kMinSafeJsInt && d <= kMaxSafeJsInt) {
            out = static_cast<std::int64_t>(d);
            return true;
        }
    }
    return false;
}

bool parseNonNegativeIndex(const Ordered& val, std::size_t& out) {
    std::int64_t raw = 0;
    if (!isSignedInt(val, raw) || raw < 0 || raw > kMaxSafeIndex) {
        return false;
    }
    if (static_cast<std::uint64_t>(raw) > static_cast<std::uint64_t>(std::numeric_limits<std::size_t>::max())) {
        return false;
    }
    out = static_cast<std::size_t>(raw);
    return true;
}

bool isEnvelopeField(std::string_view key) noexcept {
    return key == "id" || key == "projectId" || key == "name" ||
           key == "createdAt" || key == "updatedAt" ||
           key == "workflowId" || key == "schemaVersion";
}

bool idExistsInArray(const Ordered& arr, std::string_view id) {
    if (!arr.is_array()) {
        return false;
    }
    for (const auto& row : arr) {
        if (row.is_object()) {
            const auto it = row.find("id");
            if (it != row.end() && it->is_string() && it->get<std::string>() == id) {
                return true;
            }
        }
    }
    return false;
}

bool isNonEmptyString(const Ordered& val) {
    return val.is_string() && !val.get<std::string>().empty();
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

double getDoubleOr(const Ordered& obj, std::string_view key, double fallback = 0.0) {
    if (!obj.is_object()) {
        return fallback;
    }
    const auto it = obj.find(std::string(key));
    if (it != obj.end() && isFiniteNumber(*it)) {
        return it->get<double>();
    }
    return fallback;
}

bool getBoolOr(const Ordered& obj, std::string_view key, bool fallback = false) {
    if (!obj.is_object()) {
        return fallback;
    }
    const auto it = obj.find(std::string(key));
    if (it != obj.end() && it->is_boolean()) {
        return it->get<bool>();
    }
    return fallback;
}

bool hasKey(const Ordered& obj, std::string_view key) {
    return obj.is_object() && obj.find(std::string(key)) != obj.end();
}

const Ordered* findField(const Ordered& obj, std::string_view key) {
    if (!obj.is_object()) {
        return nullptr;
    }
    const auto it = obj.find(std::string(key));
    if (it == obj.end()) {
        return nullptr;
    }
    return &(*it);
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

enum class IdResolveStatus {
    Ok,
    NotFound,
    Ambiguous,
};

struct IdResolveResult {
    IdResolveStatus status = IdResolveStatus::NotFound;
    std::string id;
};

IdResolveResult resolveIdInListStatus(
    std::string_view input,
    const std::vector<std::string>& authorized) {
    if (input.empty()) {
        return {IdResolveStatus::NotFound, {}};
    }
    for (const auto& id : authorized) {
        if (id == input) {
            return {IdResolveStatus::Ok, id};
        }
    }
    if (!isLowerHexOfLength(input, 12U)) {
        return {IdResolveStatus::NotFound, {}};
    }
    std::optional<std::string> match;
    for (const auto& id : authorized) {
        if (isLowerHexOfLength(id, 32U) && std::string_view(id).starts_with(input)) {
            if (match.has_value()) {
                return {IdResolveStatus::Ambiguous, {}};
            }
            match = id;
        }
    }
    if (!match.has_value()) {
        return {IdResolveStatus::NotFound, {}};
    }
    return {IdResolveStatus::Ok, std::move(*match)};
}

bool readUniqueStringArray(const Ordered& val, std::vector<std::string>& out, bool allowEmpty) {
    if (!val.is_array()) {
        return false;
    }
    if (!allowEmpty && val.empty()) {
        return false;
    }
    out.clear();
    out.reserve(val.size());
    std::unordered_set<std::string> seen;
    for (const auto& item : val) {
        if (!isNonEmptyString(item)) {
            return false;
        }
        const std::string s = item.get<std::string>();
        if (!seen.insert(s).second) {
            return false;
        }
        out.push_back(s);
    }
    return true;
}

bool readOptionalUniqueSet(
    const Ordered& op,
    std::string_view key,
    std::unordered_set<std::string>& out) {
    out.clear();
    const Ordered* val = findField(op, key);
    if (val == nullptr) {
        return true;
    }
    std::vector<std::string> vec;
    if (!readUniqueStringArray(*val, vec, true)) {
        return false;
    }
    for (auto& s : vec) {
        out.insert(std::move(s));
    }
    return true;
}

bool hasUniqueRowIds(const Ordered& arr) {
    if (!arr.is_array()) {
        return false;
    }
    std::unordered_set<std::string> seen;
    seen.reserve(arr.size());
    for (const auto& row : arr) {
        if (!row.is_object()) {
            return false;
        }
        const std::string id = getStringOr(row, "id");
        if (id.empty() || !seen.insert(id).second) {
            return false;
        }
    }
    return true;
}

std::vector<std::string> collectRowIds(const Ordered& arr) {
    std::vector<std::string> ids;
    if (!arr.is_array()) {
        return ids;
    }
    ids.reserve(arr.size());
    for (const auto& row : arr) {
        if (row.is_object()) {
            ids.push_back(getStringOr(row, "id"));
        }
    }
    return ids;
}

bool resolveOptionalTrackIdSet(
    const Ordered& doc,
    const Ordered& op,
    std::string_view key,
    std::unordered_set<std::string>& out,
    std::string& errCodeOut,
    std::string& errMsgOut) {
    out.clear();
    const Ordered* val = findField(op, key);
    if (val == nullptr) {
        return true;
    }
    std::vector<std::string> raw;
    if (!readUniqueStringArray(*val, raw, true)) {
        errCodeOut = "invalid_argument";
        errMsgOut = std::string(key) + " must contain unique non-empty strings";
        return false;
    }
    const Ordered* tracks = findField(doc, "tracks");
    const std::vector<std::string> allTrackIds = tracks != nullptr ? collectRowIds(*tracks) : std::vector<std::string>{};
    for (const auto& entry : raw) {
        const auto resolved = resolveIdInListStatus(entry, allTrackIds);
        if (resolved.status == IdResolveStatus::NotFound) {
            errCodeOut = "not_found";
            errMsgOut = "Track not found in " + std::string(key) + ": " + entry;
            return false;
        }
        if (resolved.status == IdResolveStatus::Ambiguous) {
            errCodeOut = "ambiguous_id";
            errMsgOut = "Ambiguous track ID prefix in " + std::string(key) + ": " + entry;
            return false;
        }
        if (!out.insert(resolved.id).second) {
            errCodeOut = "invalid_argument";
            errMsgOut = "Duplicate track ID after resolution in " + std::string(key) + ": " + resolved.id;
            return false;
        }
    }
    return true;
}

bool isValidClipMediaType(std::string_view mt) noexcept {
    return mt == "image" || mt == "video" || mt == "audio" || mt == "overlay" ||
           mt == "text" || mt == "shape" || mt == "model3d" || mt == "group" ||
           mt == "adjustment" || mt == "midi";
}

bool isValidClipStatus(std::string_view st) noexcept {
    return st == "draft" || st == "queued" || st == "generating" || st == "generated" ||
           st == "stale" || st == "failed" || st == "locked" || st == "missing";
}

bool isValidClipSourceType(std::string_view st) noexcept {
    return st == "imported" || st == "generated";
}

Ordered makeCanonicalClip(
    std::string id,
    std::string trackId,
    std::string name,
    std::string mediaType,
    double startMs,
    double durationMs,
    std::string sourceType = "generated",
    std::string status = "draft") {
    Ordered clip = Ordered::object();
    clip["id"] = std::move(id);
    clip["trackId"] = std::move(trackId);
    clip["name"] = std::move(name);
    clip["startMs"] = startMs;
    clip["durationMs"] = durationMs;
    clip["mediaType"] = std::move(mediaType);
    clip["sourceType"] = std::move(sourceType);
    clip["status"] = std::move(status);
    clip["locked"] = false;
    clip["versions"] = Ordered::array();
    return clip;
}

bool validateClipRow(const Ordered& clip, std::string& errOut) {
    if (!clip.is_object()) {
        errOut = "Clip must be an object";
        return false;
    }
    if (!hasKey(clip, "id") || !isNonEmptyString(clip.at("id"))) {
        errOut = "Clip requires a non-empty string id";
        return false;
    }
    if (!hasKey(clip, "trackId") || !isNonEmptyString(clip.at("trackId"))) {
        errOut = "Clip requires a non-empty string trackId";
        return false;
    }
    if (!hasKey(clip, "name") || !clip.at("name").is_string()) {
        errOut = "Clip requires a string name";
        return false;
    }
    if (!hasKey(clip, "startMs") || !isNonNegativeNumber(clip.at("startMs"))) {
        errOut = "Clip requires a finite non-negative startMs";
        return false;
    }
    if (!hasKey(clip, "durationMs") || !isNonNegativeNumber(clip.at("durationMs"))) {
        errOut = "Clip requires a finite non-negative durationMs";
        return false;
    }
    if (!hasKey(clip, "mediaType") || !clip.at("mediaType").is_string() ||
        !isValidClipMediaType(clip.at("mediaType").get<std::string>())) {
        errOut = "Clip requires a valid mediaType";
        return false;
    }
    if (!hasKey(clip, "sourceType") || !clip.at("sourceType").is_string() ||
        !isValidClipSourceType(clip.at("sourceType").get<std::string>())) {
        errOut = "Clip requires a valid sourceType ('imported'|'generated')";
        return false;
    }
    if (!hasKey(clip, "status") || !clip.at("status").is_string() ||
        !isValidClipStatus(clip.at("status").get<std::string>())) {
        errOut = "Clip requires a valid status";
        return false;
    }
    if (!hasKey(clip, "locked") || !clip.at("locked").is_boolean()) {
        errOut = "Clip requires a boolean locked field";
        return false;
    }
    if (!hasKey(clip, "versions") || !clip.at("versions").is_array()) {
        errOut = "Clip requires a versions array";
        return false;
    }
    if (const Ordered* fadeIn = findField(clip, "fadeInMs")) {
        if (!isNonNegativeNumber(*fadeIn)) {
            errOut = "Clip fadeInMs must be a finite non-negative number";
            return false;
        }
    }
    if (const Ordered* fadeOut = findField(clip, "fadeOutMs")) {
        if (!isNonNegativeNumber(*fadeOut)) {
            errOut = "Clip fadeOutMs must be a finite non-negative number";
            return false;
        }
    }
    if (const Ordered* speed = findField(clip, "speedMultiplier")) {
        if (!isPositiveNumber(*speed)) {
            errOut = "Clip speedMultiplier must be a finite positive number";
            return false;
        }
    }
    if (const Ordered* vol = findField(clip, "volumeDb")) {
        if (!isFiniteNumber(*vol) || vol->get<double>() < -120.0 || vol->get<double>() > 24.0) {
            errOut = "Clip volumeDb must be a finite number in [-120, 24]";
            return false;
        }
    }
    if (const Ordered* opacity = findField(clip, "opacity")) {
        if (!isFiniteNumber(*opacity) || opacity->get<double>() < 0.0 || opacity->get<double>() > 1.0) {
            errOut = "Clip opacity must be a finite number in [0, 1]";
            return false;
        }
    }
    return true;
}

Ordered& innerDocRef(Ordered& root, bool wrapped) {
    return wrapped ? root["document"] : root;
}

const Ordered& innerDocConstRef(const Ordered& root, bool wrapped) {
    return wrapped ? root.at("document") : root;
}

Ordered& ensureArrayField(Ordered& doc, std::string_view key) {
    const std::string k(key);
    auto it = doc.find(k);
    if (it == doc.end() || !it->is_array()) {
        doc[k] = Ordered::array();
        it = doc.find(k);
    }
    return *it;
}

// ── Timeline Domain Math & Clip Helpers ─────────────────────────────────────

double wholeMs(double ms) {
    return std::isfinite(ms) ? std::max(0.0, std::round(ms)) : 0.0;
}

double clipStartMs(const Ordered& clip) {
    return getDoubleOr(clip, "startMs", 0.0);
}

double clipDurationMs(const Ordered& clip) {
    return getDoubleOr(clip, "durationMs", 0.0);
}

double clipEndMs(const Ordered& clip) {
    return clipStartMs(clip) + clipDurationMs(clip);
}

double sourceRate(const Ordered& clip) {
    if (getBoolOr(clip, "speedBaked", false)) {
        return 1.0;
    }
    const double speed = getDoubleOr(clip, "speedMultiplier", 1.0);
    return (std::isfinite(speed) && speed > 0.0) ? speed : 1.0;
}

bool isGroupClip(const Ordered& clip) {
    return getStringOr(clip, "mediaType") == "group";
}

bool isNoSourceClock(std::string_view mediaType) {
    return mediaType == "image" || mediaType == "text" || mediaType == "shape" ||
           mediaType == "adjustment" || mediaType == "group";
}

bool canClipFade(std::string_view mediaType) {
    return mediaType == "audio" || mediaType == "video" || mediaType == "midi";
}

bool isValidFadeShape(std::string_view shape) {
    return shape == "linear" || shape == "sCurve" || shape == "plus3dB" || shape == "minus3dB";
}

bool isValidTrackType(std::string_view type) {
    return type == "video" || type == "audio" || type == "overlay" ||
           type == "subtitle" || type == "midi" || type == "chord";
}

bool clipFitsTrack(std::string_view mediaType, std::string_view trackType) {
    if (mediaType == "audio") {
        return trackType == "audio";
    }
    if (mediaType == "midi") {
        return trackType == "midi";
    }
    if (trackType == "midi" || trackType == "subtitle" || trackType == "chord") {
        return false;
    }
    return trackType == "video" || trackType == "overlay";
}

bool isHoldRemap(const Ordered& clip) {
    const Ordered* tr = findField(clip, "timeRemap");
    if (tr == nullptr || !tr->is_object()) {
        return false;
    }
    if (getBoolOr(*tr, "hold", false)) {
        return true;
    }
    const Ordered* enabled = findField(*tr, "enabled");
    if (enabled != nullptr && enabled->is_boolean() && !enabled->get<bool>()) {
        return false;
    }
    const Ordered* kfs = findField(*tr, "keyframes");
    if (kfs != nullptr && kfs->is_array() && kfs->size() >= 2U) {
        const double first = getDoubleOr((*kfs)[0], "sourceMs", 0.0);
        bool allSame = true;
        for (std::size_t i = 1U; i < kfs->size(); ++i) {
            if (std::abs(getDoubleOr((*kfs)[i], "sourceMs", 0.0) - first) > 1e-6) {
                allSame = false;
                break;
            }
        }
        return allSame;
    }
    return false;
}

bool hasNonConstantTimeRemap(const Ordered& clip) {
    const Ordered* tr = findField(clip, "timeRemap");
    if (tr == nullptr || !tr->is_object()) {
        return false;
    }
    if (isHoldRemap(clip)) {
        return false;
    }
    const Ordered* enabled = findField(*tr, "enabled");
    if (enabled != nullptr && enabled->is_boolean() && !enabled->get<bool>()) {
        return false;
    }
    const Ordered* kfs = findField(*tr, "keyframes");
    return kfs != nullptr && kfs->is_array() && kfs->size() >= 2U;
}

std::optional<double> activeLoopMs(const Ordered& clip) {
    const Ordered* loopVal = findField(clip, "loopLengthMs");
    if (loopVal == nullptr || !isPositiveNumber(*loopVal)) {
        return std::nullopt;
    }
    const double loop = loopVal->get<double>();
    if (loop < clipDurationMs(clip) - 1e-6) {
        return loop;
    }
    return std::nullopt;
}

double docFps(const Ordered& doc) {
    const double fps = getDoubleOr(doc, "fps", kDefaultFps);
    return (std::isfinite(fps) && fps > 0.0) ? fps : kDefaultFps;
}

double docBpm(const Ordered& doc) {
    const Ordered* tempo = findField(doc, "tempo");
    if (tempo != nullptr && tempo->is_object()) {
        const double bpm = getDoubleOr(*tempo, "bpm", kDefaultBpm);
        if (std::isfinite(bpm) && bpm > 0.0) {
            return bpm;
        }
    }
    return kDefaultBpm;
}

double msToTicks(double ms, double bpm) {
    return (ms / 60000.0) * bpm * kTicksPerBeat;
}

double frameStepMs(double startMs, std::int64_t frames, double fps) {
    const double frameMs = 1000.0 / fps;
    const double currentFrame = std::round(startMs / frameMs);
    return std::max(0.0, (currentFrame + static_cast<double>(frames)) * frameMs);
}

struct IndexResolveResult {
    IdResolveStatus status = IdResolveStatus::NotFound;
    std::size_t index = 0;

    [[nodiscard]] bool ok() const noexcept {
        return status == IdResolveStatus::Ok;
    }
    [[nodiscard]] bool ambiguous() const noexcept {
        return status == IdResolveStatus::Ambiguous;
    }
};

OpExecResult makeResolveIndexError(
    const IndexResolveResult& res,
    std::string_view label,
    std::string_view capLabel,
    std::string_view rawId,
    std::string_view notFoundMessage = {}) {
    if (res.status == IdResolveStatus::Ambiguous) {
        return makeOpError(
            "ambiguous_id",
            "Ambiguous " + std::string(label) + " ID prefix: " + std::string(rawId));
    }
    if (!notFoundMessage.empty()) {
        return makeOpError("not_found", std::string(notFoundMessage));
    }
    return makeOpError("not_found", std::string(capLabel) + " not found: " + std::string(rawId));
}

OpExecResult makeClipIndexError(
    const IndexResolveResult& res,
    std::string_view rawId,
    std::string_view notFoundMessage = {}) {
    return makeResolveIndexError(res, "clip", "Clip", rawId, notFoundMessage);
}

OpExecResult makeTrackIndexError(
    const IndexResolveResult& res,
    std::string_view rawId,
    std::string_view notFoundMessage = {}) {
    return makeResolveIndexError(res, "track", "Track", rawId, notFoundMessage);
}

IndexResolveResult findTrackIndex(const Ordered& tracks, std::string_view trackId) {
    if (!tracks.is_array()) {
        return {IdResolveStatus::NotFound, 0};
    }
    const std::vector<std::string> ids = collectRowIds(tracks);
    const auto resolved = resolveIdInListStatus(trackId, ids);
    if (resolved.status != IdResolveStatus::Ok) {
        return {resolved.status, 0};
    }
    for (std::size_t i = 0; i < tracks.size(); ++i) {
        if (getStringOr(tracks[i], "id") == resolved.id) {
            return {IdResolveStatus::Ok, i};
        }
    }
    return {IdResolveStatus::NotFound, 0};
}

IndexResolveResult findClipIndex(const Ordered& clips, std::string_view clipId) {
    if (!clips.is_array()) {
        return {IdResolveStatus::NotFound, 0};
    }
    const std::vector<std::string> ids = collectRowIds(clips);
    const auto resolved = resolveIdInListStatus(clipId, ids);
    if (resolved.status != IdResolveStatus::Ok) {
        return {resolved.status, 0};
    }
    for (std::size_t i = 0; i < clips.size(); ++i) {
        if (getStringOr(clips[i], "id") == resolved.id) {
            return {IdResolveStatus::Ok, i};
        }
    }
    return {IdResolveStatus::NotFound, 0};
}

bool isTrackLocked(const Ordered& doc, std::string_view trackId) {
    const Ordered* tracks = findField(doc, "tracks");
    if (tracks == nullptr || !tracks->is_array()) {
        return false;
    }
    for (const auto& t : *tracks) {
        if (getStringOr(t, "id") == trackId && getBoolOr(t, "locked", false)) {
            return true;
        }
    }
    return false;
}

std::unordered_set<std::string> lockedTrackIdSet(const Ordered& doc) {
    std::unordered_set<std::string> out;
    const Ordered* tracks = findField(doc, "tracks");
    if (tracks == nullptr || !tracks->is_array()) {
        return out;
    }
    for (const auto& t : *tracks) {
        if (getBoolOr(t, "locked", false)) {
            out.insert(getStringOr(t, "id"));
        }
    }
    return out;
}

bool isClipLocked(const Ordered& doc, const Ordered& clip) {
    if (getBoolOr(clip, "locked", false)) {
        return true;
    }
    return isTrackLocked(doc, getStringOr(clip, "trackId"));
}

std::unordered_set<std::string> groupDescendantIds(const Ordered& clips, std::string_view groupId) {
    std::unordered_set<std::string> descendants;
    std::vector<std::string> queue;
    queue.emplace_back(groupId);
    while (!queue.empty()) {
        const std::string cur = std::move(queue.back());
        queue.pop_back();
        for (const auto& c : clips) {
            if (getStringOr(c, "parentId") == cur) {
                const std::string cid = getStringOr(c, "id");
                if (descendants.insert(cid).second) {
                    queue.push_back(cid);
                }
            }
        }
    }
    return descendants;
}

std::unordered_set<std::string> expandMoveUnitIds(
    const Ordered& clips,
    const std::vector<std::string>& roots,
    bool linked) {
    std::unordered_set<std::string> out(roots.begin(), roots.end());
    std::unordered_set<std::string> expanded;
    bool grew = true;
    while (grew) {
        grew = false;
        std::unordered_set<std::string> linkIds;
        for (const auto& c : clips) {
            const std::string cid = getStringOr(c, "id");
            if (out.find(cid) == out.end() || !expanded.insert(cid).second) {
                continue;
            }
            if (linked) {
                const std::string lid = getStringOr(c, "linkId");
                if (!lid.empty()) {
                    linkIds.insert(lid);
                }
            }
            if (isGroupClip(c)) {
                for (const auto& desc : groupDescendantIds(clips, cid)) {
                    if (out.insert(desc).second) {
                        grew = true;
                    }
                }
            }
        }
        if (linked && !linkIds.empty()) {
            for (const auto& c : clips) {
                const std::string lid = getStringOr(c, "linkId");
                if (!lid.empty() && linkIds.find(lid) != linkIds.end()) {
                    if (out.insert(getStringOr(c, "id")).second) {
                        grew = true;
                    }
                }
            }
        }
    }
    return out;
}

bool parseSelectionIds(
    const Ordered& doc,
    const Ordered& op,
    std::string& primaryIdOut,
    std::vector<std::string>& selectedOut,
    std::string& errOut,
    std::string* errCodeOut = nullptr) {
    primaryIdOut.clear();
    selectedOut.clear();
    if (errCodeOut != nullptr) {
        *errCodeOut = "invalid_argument";
    }
    const Ordered* clips = findField(doc, "clips");
    const std::vector<std::string> allIds = clips ? collectRowIds(*clips) : std::vector<std::string>{};

    const Ordered* clipVal = findField(op, "clipId");
    const Ordered* selVal = findField(op, "selectedIds");

    if (selVal == nullptr) {
        if (clipVal == nullptr || !isNonEmptyString(*clipVal)) {
            errOut = "Requires clipId or selectedIds";
            return false;
        }
        const std::string raw = clipVal->get<std::string>();
        const auto resolved = resolveIdInListStatus(raw, allIds);
        if (resolved.status == IdResolveStatus::Ambiguous) {
            if (errCodeOut != nullptr) {
                *errCodeOut = "ambiguous_id";
            }
            errOut = "Ambiguous clip ID prefix: " + raw;
            return false;
        }
        primaryIdOut = (resolved.status == IdResolveStatus::Ok) ? resolved.id : raw;
        selectedOut.push_back(primaryIdOut);
        return true;
    }

    std::vector<std::string> rawSel;
    if (!readUniqueStringArray(*selVal, rawSel, false)) {
        errOut = "selectedIds must be a non-empty array of unique non-empty strings";
        return false;
    }
    for (const auto& s : rawSel) {
        const auto resolved = resolveIdInListStatus(s, allIds);
        if (resolved.status == IdResolveStatus::Ambiguous) {
            if (errCodeOut != nullptr) {
                *errCodeOut = "ambiguous_id";
            }
            errOut = "Ambiguous clip ID prefix: " + s;
            return false;
        }
        selectedOut.push_back((resolved.status == IdResolveStatus::Ok) ? resolved.id : s);
    }

    if (clipVal != nullptr) {
        if (!isNonEmptyString(*clipVal)) {
            errOut = "clipId must be a non-empty string";
            return false;
        }
        const std::string raw = clipVal->get<std::string>();
        const auto resolved = resolveIdInListStatus(raw, allIds);
        if (resolved.status == IdResolveStatus::Ambiguous) {
            if (errCodeOut != nullptr) {
                *errCodeOut = "ambiguous_id";
            }
            errOut = "Ambiguous clip ID prefix: " + raw;
            return false;
        }
        const std::string cid = (resolved.status == IdResolveStatus::Ok) ? resolved.id : raw;
        if (std::find(selectedOut.begin(), selectedOut.end(), cid) == selectedOut.end() &&
            std::find(rawSel.begin(), rawSel.end(), raw) == rawSel.end()) {
            errOut = "clipId must be included in selectedIds when both are provided";
            return false;
        }
        primaryIdOut = cid;
    } else {
        primaryIdOut = selectedOut.front();
    }
    return true;
}

void retimeCaptionInPlace(Ordered& clip, double offsetMs, double scale = 1.0) {
    auto capIt = clip.find("caption");
    if (capIt == clip.end() || !capIt->is_object()) {
        return;
    }
    auto wordsIt = capIt->find("words");
    if (wordsIt == capIt->end() || !wordsIt->is_array()) {
        return;
    }
    for (auto& w : *wordsIt) {
        if (!w.is_object()) {
            continue;
        }
        w["startMs"] = getDoubleOr(w, "startMs", 0.0) * scale + offsetMs;
        w["endMs"] = getDoubleOr(w, "endMs", 0.0) * scale + offsetMs;
    }
}

void cleanupOrphanLinks(Ordered& clips) {
    std::unordered_map<std::string, std::size_t> counts;
    for (const auto& c : clips) {
        const std::string lid = getStringOr(c, "linkId");
        if (!lid.empty()) {
            counts[lid] += 1U;
        }
    }
    for (auto& c : clips) {
        const std::string lid = getStringOr(c, "linkId");
        if (!lid.empty() && counts[lid] < 2U) {
            c.erase("linkId");
        }
    }
}

// Trims a single clip along "start" or "end". Returns std::nullopt on invalid trim.
std::optional<Ordered> trimSingleClip(
    const Ordered& clip,
    std::string_view edge,
    double deltaMs,
    std::optional<double> maxSourceDurationMs,
    double bpm,
    std::string& errOut) {
    if (hasNonConstantTimeRemap(clip)) {
        errOut = "Cannot trim a time-remapped clip";
        return std::nullopt;
    }
    if (!std::isfinite(deltaMs)) {
        errOut = "deltaMs must be finite";
        return std::nullopt;
    }

    const double startMs = clipStartMs(clip);
    const double durationMs = clipDurationMs(clip);
    const double rate = sourceRate(clip);
    const double inPointMs = getDoubleOr(clip, "inPointMs", 0.0);
    const std::optional<double> loopMs = activeLoopMs(clip);
    const double outPointMs = hasKey(clip, "outPointMs")
                                  ? getDoubleOr(clip, "outPointMs", 0.0)
                                  : inPointMs + loopMs.value_or(durationMs) * rate;

    const bool hold = isHoldRemap(clip);
    const bool isPatternHead = hasKey(clip, "pattern") && edge == "start";
    const bool loopedEnd = (edge == "end" && loopMs.has_value());
    const double sourceDeltaMs = (hold || loopedEnd) ? 0.0 : deltaMs * rate;
    const bool hasMaxSourceDuration = !hold && !loopedEnd && maxSourceDurationMs.has_value();
    const double maxSourceDurationVal = maxSourceDurationMs.value_or(0.0);

    const double nextStartMs = (edge == "start") ? (startMs - deltaMs) : startMs;
    const double nextDurationMs = durationMs + deltaMs;

    std::optional<std::int64_t> nextPatternPhase;
    if (isPatternHead) {
        const double rawBasePhase = getDoubleOr(clip, "patternPhaseTicks", 0.0);
        const double inTicks = std::round(msToTicks(inPointMs, bpm));
        const double deltaTicks = std::round(msToTicks(-deltaMs, bpm));
        if (!std::isfinite(rawBasePhase) || !std::isfinite(inTicks) || !std::isfinite(deltaTicks)) {
            errOut = "trimClip phase tick calculation overflowed";
            return std::nullopt;
        }
        std::int64_t phaseInt = 0;
        if (!doubleToInt64Checked(rawBasePhase + inTicks + deltaTicks, phaseInt)) {
            errOut = "trimClip phase tick calculation is out of representable range";
            return std::nullopt;
        }
        nextPatternPhase = phaseInt;
    }

    const double rawInPointMs = isPatternHead
                                    ? 0.0
                                    : ((edge == "start") ? (inPointMs - sourceDeltaMs) : inPointMs);
    const double headOverhangMs =
        (rawInPointMs < 0.0 && isNoSourceClock(getStringOr(clip, "mediaType")))
            ? -rawInPointMs
            : 0.0;
    const double nextInPointMs = rawInPointMs + headOverhangMs;
    const double calcOutPointMs =
        isPatternHead
            ? nextDurationMs
            : (((edge == "end") ? (outPointMs + sourceDeltaMs) : outPointMs) + headOverhangMs);

    if (!std::isfinite(nextStartMs) || !std::isfinite(nextDurationMs) ||
        !std::isfinite(nextInPointMs) || !std::isfinite(calcOutPointMs)) {
        errOut = "trimClip timing calculation is not finite";
        return std::nullopt;
    }

    double nextOutPointMs = calcOutPointMs;
    if (hasMaxSourceDuration &&
        calcOutPointMs > maxSourceDurationVal &&
        (calcOutPointMs - maxSourceDurationVal) <= kSourceBoundToleranceMs) {
        nextOutPointMs = maxSourceDurationVal;
    }

    if (nextDurationMs <= 0.0) {
        errOut = "trimClip would result in a non-positive duration";
        return std::nullopt;
    }
    if (!hold && (nextInPointMs < -kSourceBoundToleranceMs ||
                  (nextPatternPhase.has_value() && *nextPatternPhase < 0))) {
        errOut = "trimClip cannot extend before source start";
        return std::nullopt;
    }
    if (nextStartMs < -kSourceBoundToleranceMs) {
        errOut = "trimClip cannot start before zero on the timeline";
        return std::nullopt;
    }
    if (hasMaxSourceDuration && sourceDeltaMs > 0.0 &&
        nextOutPointMs > maxSourceDurationVal) {
        errOut = "trimClip cannot extend beyond source out-point";
        return std::nullopt;
    }

    Ordered next = clip;
    next["startMs"] = std::max(0.0, nextStartMs);
    next["durationMs"] = nextDurationMs;
    if (!hold) {
        next["inPointMs"] = std::max(0.0, nextInPointMs);
        next["outPointMs"] = nextOutPointMs;
    }
    if (nextPatternPhase.has_value()) {
        if (*nextPatternPhase > 0) {
            next["patternPhaseTicks"] = *nextPatternPhase;
        } else {
            next.erase("patternPhaseTicks");
        }
    }
    if (hasKey(next, "loopLengthMs") && !activeLoopMs(next).has_value()) {
        next.erase("loopLengthMs");
        if (!hold) {
            next["outPointMs"] = std::max(0.0, nextInPointMs) + nextDurationMs * rate;
        }
    }
    if (edge == "start") {
        retimeCaptionInPlace(next, startMs - next["startMs"].get<double>(), 1.0);
    }
    return next;
}

// ── Canonical Curves, Keyframes & Animation Partition Helpers ───────────────

constexpr double kKeyTimeToleranceMs = 0.5;
constexpr double kSourceCurveEpsilonMs = 1e-6;

double keyTimeTolerance(double durationMs) noexcept {
    return durationMs > 0.0 ? kKeyTimeToleranceMs / durationMs : 1e-4;
}

double toNormalizedT(double durationMs, double atMs) noexcept {
    if (durationMs <= 0.0 || !std::isfinite(atMs)) {
        return 0.0;
    }
    return std::clamp(atMs / durationMs, 0.0, 1.0);
}

bool isParamCurveProperty(std::string_view prop) noexcept {
    return prop == "volumeDb" || prop == "cropLeft" || prop == "cropRight" ||
           prop == "cropTop" || prop == "cropBottom" || prop == "borderRadius" ||
           prop == "perspective" || prop == "depthPx" || prop.starts_with("effect:");
}

bool isKeyframeAnimationObj(const Ordered& anim) {
    if (!anim.is_object()) {
        return false;
    }
    if (getStringOr(anim, "preset") != "custom" || getStringOr(anim, "role") != "emphasis") {
        return false;
    }
    if (std::abs(getDoubleOr(anim, "delayMs", 0.0)) > 1e-9) {
        return false;
    }
    const Ordered* params = findField(anim, "params");
    return params != nullptr && params->is_object() && getBoolOr(*params, "keyframed", false);
}

bool isSourceAnchoredAnimationObj(const Ordered& anim) {
    if (!anim.is_object() || getStringOr(anim, "preset") != "custom") {
        return false;
    }
    const Ordered* custom = findField(anim, "custom");
    if (custom == nullptr || !custom->is_object()) {
        return false;
    }
    if (getStringOr(*custom, "timeBase") != "source") {
        return false;
    }
    const Ordered* curves = findField(*custom, "curves");
    return curves != nullptr && curves->is_array() && !curves->empty();
}

std::optional<std::size_t> findKeyframeAnimationIndex(const Ordered& animations) {
    if (!animations.is_array()) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < animations.size(); ++i) {
        if (isKeyframeAnimationObj(animations[i])) {
            return i;
        }
    }
    return std::nullopt;
}

double evalCurveEasing(std::string_view easingName, double t) noexcept {
    t = std::clamp(t, 0.0, 1.0);
    if (easingName == "step") {
        return t < 1.0 ? 0.0 : 1.0;
    }
    if (easingName == "easeIn" || easingName == "ease-in") {
        return t * t;
    }
    if (easingName == "easeOut" || easingName == "ease-out") {
        return t * (2.0 - t);
    }
    if (easingName == "easeInOut" || easingName == "ease-in-out") {
        return t < 0.5 ? 2.0 * t * t : 1.0 - std::pow(-2.0 * t + 2.0, 2.0) / 2.0;
    }
    return t;
}

double curveValueAtT(const std::vector<Ordered>& sortedKfs, double t) {
    if (sortedKfs.empty()) {
        return 0.0;
    }
    const double t0 = getDoubleOr(sortedKfs.front(), "t", 0.0);
    if (t <= t0) {
        return getDoubleOr(sortedKfs.front(), "value", 0.0);
    }
    const double tLast = getDoubleOr(sortedKfs.back(), "t", 0.0);
    if (t >= tLast) {
        return getDoubleOr(sortedKfs.back(), "value", 0.0);
    }
    for (std::size_t i = 1; i < sortedKfs.size(); ++i) {
        const double ti = getDoubleOr(sortedKfs[i], "t", 0.0);
        if (t > ti) {
            continue;
        }
        const double tPrev = getDoubleOr(sortedKfs[i - 1], "t", 0.0);
        const double vPrev = getDoubleOr(sortedKfs[i - 1], "value", 0.0);
        const double vCurr = getDoubleOr(sortedKfs[i], "value", 0.0);
        const double span = ti - tPrev;
        const std::string easing = getStringOr(sortedKfs[i], "easing", "linear");
        const double f = span > 0.0 ? evalCurveEasing(easing, (t - tPrev) / span) : 1.0;
        return vPrev + (vCurr - vPrev) * f;
    }
    return getDoubleOr(sortedKfs.back(), "value", 0.0);
}

std::vector<Ordered> sortedKeyframesOf(const Ordered& kfsJson, std::string_view overrideEasing = {}) {
    std::vector<Ordered> sorted;
    if (!kfsJson.is_array()) {
        return sorted;
    }
    sorted.reserve(kfsJson.size());
    for (const auto& kf : kfsJson) {
        if (!kf.is_object() || !hasKey(kf, "t") || !hasKey(kf, "value") ||
            !isFiniteNumber(kf.at("t")) || !isFiniteNumber(kf.at("value"))) {
            continue;
        }
        Ordered copy = kf;
        if (!overrideEasing.empty()) {
            copy["easing"] = std::string(overrideEasing);
        }
        sorted.push_back(std::move(copy));
    }
    std::stable_sort(sorted.begin(), sorted.end(), [](const Ordered& a, const Ordered& b) {
        return getDoubleOr(a, "t", 0.0) < getDoubleOr(b, "t", 0.0);
    });
    return sorted;
}

Ordered sliceCurveObj(const Ordered& curve, double fromT, double toT, double tolerance) {
    const Ordered* kfsVal = findField(curve, "keyframes");
    if (kfsVal == nullptr || !kfsVal->is_array() || kfsVal->empty()) {
        return curve;
    }
    const double span = toT - fromT;
    if (span <= 0.0) {
        return curve;
    }
    const auto sorted = sortedKeyframesOf(*kfsVal);
    if (sorted.empty()) {
        return curve;
    }

    Ordered outKfs = Ordered::array();
    Ordered head = Ordered::object();
    head["t"] = 0.0;
    head["value"] = curveValueAtT(sorted, fromT);
    outKfs.push_back(std::move(head));

    for (const auto& kf : sorted) {
        const double kt = getDoubleOr(kf, "t", 0.0);
        if (kt > fromT + tolerance && kt < toT - tolerance) {
            Ordered mid = kf;
            mid["t"] = std::clamp((kt - fromT) / span, 0.0, 1.0);
            outKfs.push_back(std::move(mid));
        }
    }

    Ordered tail = Ordered::object();
    tail["t"] = 1.0;
    tail["value"] = curveValueAtT(sorted, toT);
    for (const auto& kf : sorted) {
        if (getDoubleOr(kf, "t", 0.0) >= toT - tolerance) {
            if (const Ordered* easing = findField(kf, "easing"); easing != nullptr && easing->is_string()) {
                tail["easing"] = *easing;
            }
            break;
        }
    }
    outKfs.push_back(std::move(tail));

    Ordered out = curve;
    out["keyframes"] = std::move(outKfs);
    return out;
}

Ordered sliceParamCurvesArr(const Ordered& paramCurves, double fromT, double toT, double clipDurationMs) {
    const double tolerance = clipDurationMs > 0.0 ? 0.5 / clipDurationMs : 0.0;
    Ordered out = Ordered::array();
    for (const auto& curve : paramCurves) {
        if (curve.is_object()) {
            out.push_back(sliceCurveObj(curve, fromT, toT, tolerance));
        }
    }
    return out;
}

Ordered sliceSourceCurveObj(const Ordered& curve, double fromMs, double toMs) {
    const Ordered* kfsVal = findField(curve, "keyframes");
    if (kfsVal == nullptr || !kfsVal->is_array() || kfsVal->empty()) {
        return curve;
    }
    std::vector<Ordered> kfs;
    std::vector<double> times;
    kfs.reserve(kfsVal->size());
    times.reserve(kfsVal->size());
    for (const auto& kf : *kfsVal) {
        const Ordered* sms = findField(kf, "sourceMs");
        if (sms == nullptr || !isFiniteNumber(*sms)) {
            return curve;
        }
        kfs.push_back(kf);
        times.push_back(sms->get<double>());
    }

    const auto valueAtSourceMs = [&](double atMs) -> double {
        if (atMs <= times.front()) {
            return getDoubleOr(kfs.front(), "value", 0.0);
        }
        if (atMs >= times.back()) {
            return getDoubleOr(kfs.back(), "value", 0.0);
        }
        for (std::size_t i = 1; i < times.size(); ++i) {
            if (atMs > times[i]) {
                continue;
            }
            const double span = times[i] - times[i - 1];
            const double segT = span > 0.0 ? (atMs - times[i - 1]) / span : 0.0;
            const double f = evalCurveEasing(getStringOr(kfs[i], "easing", "linear"), segT);
            const double v0 = getDoubleOr(kfs[i - 1], "value", 0.0);
            const double v1 = getDoubleOr(kfs[i], "value", 0.0);
            return v0 + (v1 - v0) * f;
        }
        return getDoubleOr(kfs.back(), "value", 0.0);
    };

    std::vector<Ordered> kept;
    for (std::size_t i = 0; i < kfs.size(); ++i) {
        if (times[i] >= fromMs - kSourceCurveEpsilonMs && times[i] <= toMs + kSourceCurveEpsilonMs) {
            Ordered c = kfs[i];
            c["sourceMs"] = times[i];
            kept.push_back(std::move(c));
        }
    }

    std::vector<Ordered> sliced;
    if (kept.empty() || getDoubleOr(kept.front(), "sourceMs", 0.0) > fromMs + kSourceCurveEpsilonMs) {
        Ordered head = Ordered::object();
        head["t"] = 0.0;
        head["value"] = valueAtSourceMs(fromMs);
        head["sourceMs"] = fromMs;
        sliced.push_back(std::move(head));
    }
    for (auto& k : kept) {
        sliced.push_back(std::move(k));
    }
    if (kept.empty() || getDoubleOr(sliced.back(), "sourceMs", 0.0) < toMs - kSourceCurveEpsilonMs) {
        Ordered tail = Ordered::object();
        tail["t"] = 1.0;
        tail["value"] = valueAtSourceMs(toMs);
        tail["sourceMs"] = toMs;
        for (std::size_t i = 0; i < times.size(); ++i) {
            if (times[i] >= toMs) {
                if (const Ordered* easing = findField(kfs[i], "easing"); easing != nullptr && easing->is_string()) {
                    tail["easing"] = *easing;
                }
                break;
            }
        }
        sliced.push_back(std::move(tail));
    }

    const double firstMs = getDoubleOr(sliced.front(), "sourceMs", 0.0);
    const double span = getDoubleOr(sliced.back(), "sourceMs", 0.0) - firstMs;
    Ordered outKfs = Ordered::array();
    for (auto& kf : sliced) {
        kf["t"] = span > 0.0 ? (getDoubleOr(kf, "sourceMs", 0.0) - firstMs) / span : 0.0;
        outKfs.push_back(std::move(kf));
    }
    Ordered out = curve;
    out["keyframes"] = std::move(outKfs);
    return out;
}

Ordered sliceSourceAnimationObj(const Ordered& anim, double fromMs, double toMs, double clipDurationMs) {
    const Ordered* custom = findField(anim, "custom");
    if (custom == nullptr || !custom->is_object()) {
        return anim;
    }
    Ordered next = anim;
    next["delayMs"] = 0.0;
    Ordered nextCustom = *custom;
    Ordered nextCurves = Ordered::array();
    if (const Ordered* curves = findField(*custom, "curves"); curves != nullptr && curves->is_array()) {
        for (const auto& c : *curves) {
            nextCurves.push_back(c.is_object() ? sliceSourceCurveObj(c, fromMs, toMs) : c);
        }
    }
    nextCustom["curves"] = std::move(nextCurves);
    next["custom"] = std::move(nextCustom);
    if (getStringOr(anim, "role") != "loop") {
        next["durationMs"] = std::max(1.0, clipDurationMs);
    }
    return next;
}

Ordered sliceKeyframeAnimationObj(const Ordered& anim, double fromT, double toT, double durationMs) {
    const double span = toT - fromT;
    Ordered next = anim;
    next["durationMs"] = std::max(1.0, durationMs);
    const Ordered* custom = findField(anim, "custom");
    if (custom == nullptr || !custom->is_object() || span <= 0.0) {
        return next;
    }
    const double tolerance = keyTimeTolerance(durationMs / span);
    Ordered nextCustom = *custom;
    Ordered nextCurves = Ordered::array();
    if (const Ordered* curves = findField(*custom, "curves"); curves != nullptr && curves->is_array()) {
        for (const auto& c : *curves) {
            nextCurves.push_back(c.is_object() ? sliceCurveObj(c, fromT, toT, tolerance) : c);
        }
    }
    nextCustom["curves"] = std::move(nextCurves);
    next["custom"] = std::move(nextCustom);
    return next;
}

Ordered joinCurvesArr(
    const Ordered* leftArr,
    const Ordered* rightArr,
    double leftDurationMs,
    double rightDurationMs) {
    const bool hasLeft = leftArr != nullptr && leftArr->is_array() && !leftArr->empty();
    const bool hasRight = rightArr != nullptr && rightArr->is_array() && !rightArr->empty();
    if (!hasLeft && !hasRight) {
        return Ordered::array();
    }
    const double total = leftDurationMs + rightDurationMs;
    const double cut = total > 0.0 ? leftDurationMs / total : 0.0;

    std::vector<std::string> names;
    std::unordered_set<std::string> seen;
    const auto collectNames = [&](const Ordered* arr) {
        if (arr == nullptr || !arr->is_array()) {
            return;
        }
        for (const auto& c : *arr) {
            const std::string p = getStringOr(c, "property");
            if (!p.empty() && seen.insert(p).second) {
                names.push_back(p);
            }
        }
    };
    collectNames(leftArr);
    collectNames(rightArr);

    const auto findCurve = [](const Ordered* arr, std::string_view prop) -> const Ordered* {
        if (arr == nullptr || !arr->is_array()) {
            return nullptr;
        }
        for (const auto& c : *arr) {
            if (getStringOr(c, "property") == prop) {
                return &c;
            }
        }
        return nullptr;
    };

    Ordered out = Ordered::array();
    for (const auto& prop : names) {
        std::vector<Ordered> placed;
        if (const Ordered* lc = findCurve(leftArr, prop)) {
            if (const Ordered* kfs = findField(*lc, "keyframes"); kfs != nullptr && kfs->is_array()) {
                for (const auto& kf : *kfs) {
                    Ordered copy = kf;
                    copy["t"] = getDoubleOr(kf, "t", 0.0) * cut;
                    placed.push_back(std::move(copy));
                }
            }
        }
        if (const Ordered* rc = findCurve(rightArr, prop)) {
            if (const Ordered* kfs = findField(*rc, "keyframes"); kfs != nullptr && kfs->is_array()) {
                for (const auto& kf : *kfs) {
                    Ordered copy = kf;
                    copy["t"] = cut + getDoubleOr(kf, "t", 0.0) * (1.0 - cut);
                    placed.push_back(std::move(copy));
                }
            }
        }
        Ordered dedup = Ordered::array();
        for (std::size_t i = 0; i < placed.size(); ++i) {
            if (i > 0 &&
                getDoubleOr(placed[i], "t", 0.0) == getDoubleOr(placed[i - 1], "t", 0.0) &&
                getDoubleOr(placed[i], "value", 0.0) == getDoubleOr(placed[i - 1], "value", 0.0)) {
                continue;
            }
            dedup.push_back(std::move(placed[i]));
        }
        Ordered curve = Ordered::object();
        curve["property"] = prop;
        curve["keyframes"] = std::move(dedup);
        out.push_back(std::move(curve));
    }
    return out;
}

double midiCurveValueAt(const Ordered& points, std::int64_t tick, bool step) {
    if (!points.is_array() || points.empty()) {
        return 0.0;
    }
    std::vector<std::pair<double, double>> pts;
    pts.reserve(points.size());
    for (const auto& p : points) {
        if (p.is_object()) {
            pts.emplace_back(getDoubleOr(p, "tick", 0.0), getDoubleOr(p, "value", 0.0));
        }
    }
    if (pts.empty()) {
        return 0.0;
    }
    std::stable_sort(pts.begin(), pts.end(), [](const auto& a, const auto& b) {
        return a.first < b.first;
    });
    const double t = static_cast<double>(tick);
    if (t <= pts.front().first) {
        return pts.front().second;
    }
    if (t >= pts.back().first) {
        return pts.back().second;
    }
    for (std::size_t i = 1; i < pts.size(); ++i) {
        if (t > pts[i].first) {
            continue;
        }
        if (step) {
            return pts[i - 1].second;
        }
        const double span = pts[i].first - pts[i - 1].first;
        if (span <= 0.0) {
            return pts[i].second;
        }
        return pts[i - 1].second + (pts[i].second - pts[i - 1].second) * ((t - pts[i - 1].first) / span);
    }
    return pts.back().second;
}

std::int64_t noteDurationTickOf(const Ordered& note) {
    if (const Ordered* d = findField(note, "durationTick"); d != nullptr && isFiniteNumber(*d)) {
        return std::max<std::int64_t>(1, static_cast<std::int64_t>(std::llround(d->get<double>())));
    }
    return 1;
}

std::int64_t noteStartTickOf(const Ordered& note) {
    if (const Ordered* s = findField(note, "startTick"); s != nullptr && isFiniteNumber(*s)) {
        return std::max<std::int64_t>(0, static_cast<std::int64_t>(std::llround(s->get<double>())));
    }
    return 0;
}

// Splits a single clip at `atMs`. Caller verifies startMs < atMs < endMs.
std::pair<Ordered, Ordered> splitSingleClip(
    const Ordered& clip,
    double atMs,
    double bpm,
    std::string_view crossing,
    std::string rightId,
    MintContext& mint) {
    const double startMs = clipStartMs(clip);
    const double durationMs = clipDurationMs(clip);
    const double leftDuration = atMs - startMs;
    const double rightDuration = durationMs - leftDuration;
    const double rate = sourceRate(clip);
    const double inPointMs = getDoubleOr(clip, "inPointMs", 0.0);
    const double splitSourceMs = inPointMs + leftDuration * rate;
    const double outPointMs = hasKey(clip, "outPointMs")
                                  ? getDoubleOr(clip, "outPointMs", 0.0)
                                  : inPointMs + durationMs * rate;
    const bool hold = isHoldRemap(clip);

    Ordered left = clip;
    left["durationMs"] = leftDuration;
    if (!hold) {
        left["inPointMs"] = inPointMs;
        left["outPointMs"] = splitSourceMs;
    }
    left.erase("fadeOutMs");
    left.erase("fadeOutShape");

    Ordered right = clip;
    right["id"] = std::move(rightId);
    right["startMs"] = atMs;
    right["durationMs"] = rightDuration;
    if (!hold) {
        right["inPointMs"] = splitSourceMs;
        right["outPointMs"] = outPointMs;
    }
    right.erase("transitionIn");
    right.erase("fadeInMs");
    right.erase("fadeInShape");

    // Split caption words: each word owned by start time only (matching splitClip.ts).
    if (hasKey(clip, "caption") && clip.at("caption").is_object() &&
        hasKey(clip.at("caption"), "words") && clip.at("caption").at("words").is_array()) {
        Ordered leftWords = Ordered::array();
        Ordered rightWords = Ordered::array();
        for (const auto& w : clip.at("caption").at("words")) {
            if (!w.is_object()) {
                continue;
            }
            const double ws = getDoubleOr(w, "startMs", 0.0);
            const double we = getDoubleOr(w, "endMs", 0.0);
            if (ws < leftDuration) {
                Ordered lw = w;
                lw["endMs"] = std::min(we, leftDuration);
                leftWords.push_back(std::move(lw));
            } else {
                Ordered rw = w;
                rw["startMs"] = std::max(0.0, ws - leftDuration);
                rw["endMs"] = std::min(we - leftDuration, rightDuration);
                rightWords.push_back(std::move(rw));
            }
        }
        left["caption"]["words"] = std::move(leftWords);
        right["caption"]["words"] = std::move(rightWords);
    }

    // Slice paramCurves over each half (matching splitClip.ts & paramCurves.ts).
    if (hasKey(clip, "paramCurves") && clip.at("paramCurves").is_array()) {
        const double cutT = durationMs > 0.0 ? leftDuration / durationMs : 0.0;
        left["paramCurves"] = sliceParamCurvesArr(clip.at("paramCurves"), 0.0, cutT, durationMs);
        right["paramCurves"] = sliceParamCurvesArr(clip.at("paramCurves"), cutT, 1.0, durationMs);
    }

    // Partition animations by role & timeBase with deterministic IDs (matching splitClip.ts).
    if (hasKey(clip, "animations") && clip.at("animations").is_array()) {
        const double leftOutMs = hold ? outPointMs : splitSourceMs;
        const double rightInMs = hold ? inPointMs : splitSourceMs;
        const double cutT = durationMs > 0.0 ? leftDuration / durationMs : 0.0;
        Ordered leftAnims = Ordered::array();
        Ordered rightAnims = Ordered::array();
        for (const auto& anim : clip.at("animations")) {
            if (!anim.is_object()) {
                continue;
            }
            if (isSourceAnchoredAnimationObj(anim)) {
                leftAnims.push_back(sliceSourceAnimationObj(anim, inPointMs, leftOutMs, leftDuration));
                Ordered ra = sliceSourceAnimationObj(anim, rightInMs, outPointMs, rightDuration);
                ra["id"] = mint.nextId();
                rightAnims.push_back(std::move(ra));
            } else if (isKeyframeAnimationObj(anim)) {
                leftAnims.push_back(sliceKeyframeAnimationObj(anim, 0.0, cutT, leftDuration));
                Ordered ra = sliceKeyframeAnimationObj(anim, cutT, 1.0, rightDuration);
                ra["id"] = mint.nextId();
                rightAnims.push_back(std::move(ra));
            } else {
                const std::string role = getStringOr(anim, "role");
                if (role == "in") {
                    leftAnims.push_back(anim);
                } else if (role == "out") {
                    Ordered ra = anim;
                    ra["id"] = mint.nextId();
                    rightAnims.push_back(std::move(ra));
                } else if (role == "emphasis") {
                    const double delayMs = std::max(0.0, getDoubleOr(anim, "delayMs", 0.0));
                    if (delayMs < leftDuration) {
                        leftAnims.push_back(anim);
                    } else {
                        Ordered ra = anim;
                        ra["id"] = mint.nextId();
                        ra["delayMs"] = delayMs - leftDuration;
                        rightAnims.push_back(std::move(ra));
                    }
                } else {
                    leftAnims.push_back(anim);
                    Ordered ra = anim;
                    ra["id"] = mint.nextId();
                    const double delayMs = getDoubleOr(anim, "delayMs", 0.0);
                    const std::string preset = getStringOr(anim, "preset");
                    ra["delayMs"] = (preset == "kenBurns") ? std::max(0.0, delayMs) : (delayMs - leftDuration);
                    rightAnims.push_back(std::move(ra));
                }
            }
        }
        left["animations"] = std::move(leftAnims);
        right["animations"] = std::move(rightAnims);
    }

    // Split MIDI pattern or notes/controllers (matching splitClip.ts, CPP-32).
    if (getStringOr(clip, "mediaType") == "midi" && hasKey(clip, "pattern")) {
        const std::int64_t basePhase =
            static_cast<std::int64_t>(std::llround(getDoubleOr(clip, "patternPhaseTicks", 0.0))) +
            static_cast<std::int64_t>(std::llround(msToTicks(inPointMs, bpm)));
        const std::int64_t cutOffsetTicks = static_cast<std::int64_t>(std::llround(msToTicks(leftDuration, bpm)));
        left.erase("notes");
        left.erase("controllers");
        right.erase("notes");
        right.erase("controllers");
        left["inPointMs"] = 0.0;
        right["inPointMs"] = 0.0;
        if (basePhase > 0) {
            left["patternPhaseTicks"] = basePhase;
        } else {
            left.erase("patternPhaseTicks");
        }
        right["patternPhaseTicks"] = std::max<std::int64_t>(0, basePhase + cutOffsetTicks);
        if (hasKey(clip, "outPointMs")) {
            left["outPointMs"] = leftDuration;
            right["outPointMs"] = rightDuration;
        } else {
            left.erase("outPointMs");
            right.erase("outPointMs");
        }
    } else if (getStringOr(clip, "mediaType") == "midi" || hasKey(clip, "notes") || hasKey(clip, "controllers")) {
        const std::int64_t windowStartTick = static_cast<std::int64_t>(std::llround(msToTicks(inPointMs, bpm)));
        const std::int64_t windowEndTick = static_cast<std::int64_t>(std::llround(msToTicks(inPointMs + durationMs, bpm)));
        const std::int64_t cutTick = static_cast<std::int64_t>(std::llround(msToTicks(inPointMs + leftDuration, bpm)));

        if (hasKey(clip, "notes") && clip.at("notes").is_array()) {
            Ordered leftNotes = Ordered::array();
            std::vector<Ordered> rightPrepended;
            std::vector<Ordered> rightNormal;
            for (const auto& n : clip.at("notes")) {
                if (!n.is_object()) {
                    continue;
                }
                const std::int64_t ns = noteStartTickOf(n);
                if (ns < windowStartTick || ns >= windowEndTick) {
                    continue;
                }
                if (ns >= cutTick) {
                    Ordered rn = n;
                    rn["id"] = mint.nextId();
                    rn["startTick"] = ns - cutTick;
                    rightNormal.push_back(std::move(rn));
                    continue;
                }
                const std::int64_t nd = noteDurationTickOf(n);
                const std::int64_t ne = ns + nd;
                if (ne <= cutTick) {
                    leftNotes.push_back(n);
                    continue;
                }
                const std::int64_t keptLen = std::max<std::int64_t>(1, cutTick - ns);
                Ordered ln = n;
                ln["durationTick"] = keptLen;
                ln.erase("durationTicks");
                leftNotes.push_back(std::move(ln));
                if (crossing == "split") {
                    Ordered rn = n;
                    rn["id"] = mint.nextId();
                    rn["startTick"] = static_cast<std::int64_t>(0);
                    rn["durationTick"] = std::max<std::int64_t>(1, ne - cutTick);
                    rn.erase("durationTicks");
                    rightPrepended.push_back(std::move(rn));
                }
            }
            Ordered rightNotes = Ordered::array();
            for (auto& rn : rightPrepended) {
                rightNotes.push_back(std::move(rn));
            }
            for (auto& rn : rightNormal) {
                rightNotes.push_back(std::move(rn));
            }
            left["notes"] = std::move(leftNotes);
            right["notes"] = std::move(rightNotes);
        }

        if (hasKey(clip, "controllers") && clip.at("controllers").is_array()) {
            Ordered leftLanes = Ordered::array();
            Ordered rightLanes = Ordered::array();
            for (const auto& lane : clip.at("controllers")) {
                if (!lane.is_object() || !hasKey(lane, "points") || !lane.at("points").is_array()) {
                    continue;
                }
                const Ordered& rawPts = lane.at("points");
                const bool step = getStringOr(lane, "interpolation") == "step";
                std::vector<Ordered> visible;
                bool anyBeforeWindow = false;
                bool anyAfterWindow = false;
                for (const auto& p : rawPts) {
                    if (!p.is_object()) {
                        continue;
                    }
                    const auto pt = static_cast<std::int64_t>(std::llround(getDoubleOr(p, "tick", 0.0)));
                    if (pt < windowStartTick) {
                        anyBeforeWindow = true;
                    } else if (pt >= windowEndTick) {
                        anyAfterWindow = true;
                    } else {
                        visible.push_back(p);
                    }
                }
                if (anyBeforeWindow &&
                    (visible.empty() || static_cast<std::int64_t>(std::llround(getDoubleOr(visible.front(), "tick", 0.0))) > windowStartTick)) {
                    Ordered held = Ordered::object();
                    held["id"] = mint.nextId();
                    held["tick"] = windowStartTick;
                    held["value"] = static_cast<std::int64_t>(std::llround(midiCurveValueAt(rawPts, windowStartTick, step)));
                    visible.insert(visible.begin(), std::move(held));
                }
                if (!step && !visible.empty() && anyAfterWindow &&
                    static_cast<std::int64_t>(std::llround(getDoubleOr(visible.back(), "tick", 0.0))) < windowEndTick - 1) {
                    Ordered edge = Ordered::object();
                    edge["id"] = mint.nextId();
                    edge["tick"] = windowEndTick - 1;
                    edge["value"] = static_cast<std::int64_t>(std::llround(midiCurveValueAt(rawPts, windowEndTick - 1, false)));
                    visible.push_back(std::move(edge));
                }
                Ordered before = Ordered::array();
                std::vector<Ordered> after;
                for (const auto& p : visible) {
                    const auto pt = static_cast<std::int64_t>(std::llround(getDoubleOr(p, "tick", 0.0)));
                    if (pt < cutTick) {
                        before.push_back(p);
                    } else {
                        after.push_back(p);
                    }
                }
                if (!step && !before.empty() && !after.empty() &&
                    static_cast<std::int64_t>(std::llround(getDoubleOr(before.back(), "tick", 0.0))) < cutTick - 1) {
                    Ordered edge = Ordered::object();
                    edge["id"] = mint.nextId();
                    edge["tick"] = cutTick - 1;
                    edge["value"] = static_cast<std::int64_t>(std::llround(midiCurveValueAt(rawPts, cutTick - 1, false)));
                    before.push_back(std::move(edge));
                }
                if (!before.empty()) {
                    Ordered lLane = lane;
                    lLane["points"] = std::move(before);
                    leftLanes.push_back(std::move(lLane));
                }
                if (after.empty() && leftLanes.empty()) {
                    continue;
                }
                Ordered rPts = Ordered::array();
                for (auto& p : after) {
                    Ordered rp = p;
                    rp["id"] = mint.nextId();
                    rp["tick"] = static_cast<std::int64_t>(std::llround(getDoubleOr(p, "tick", 0.0))) - cutTick;
                    rPts.push_back(std::move(rp));
                }
                if (visible.size() != after.size() &&
                    (rPts.empty() || static_cast<std::int64_t>(std::llround(getDoubleOr(rPts.front(), "tick", 0.0))) > 0)) {
                    Ordered carried = Ordered::object();
                    carried["id"] = mint.nextId();
                    carried["tick"] = static_cast<std::int64_t>(0);
                    carried["value"] = static_cast<std::int64_t>(std::llround(midiCurveValueAt(rawPts, cutTick, step)));
                    Ordered prep = Ordered::array();
                    prep.push_back(std::move(carried));
                    for (auto& rp : rPts) {
                        prep.push_back(std::move(rp));
                    }
                    rPts = std::move(prep);
                }
                if (!rPts.empty()) {
                    Ordered rLane = lane;
                    rLane["id"] = mint.nextId();
                    rLane["points"] = std::move(rPts);
                    rightLanes.push_back(std::move(rLane));
                }
            }
            left["controllers"] = std::move(leftLanes);
            right["controllers"] = std::move(rightLanes);
        }

        if (getStringOr(clip, "mediaType") == "midi") {
            right["inPointMs"] = 0.0;
            if (hasKey(clip, "outPointMs")) {
                right["outPointMs"] = rightDuration;
            } else {
                right.erase("outPointMs");
            }
        }
    }

    return {std::move(left), std::move(right)};
}

bool clearClipWindow(
    const Ordered& source,
    double startMs,
    double endMs,
    double bpm,
    MintContext& mint,
    std::vector<Ordered>& outPieces,
    std::string& errOut) {
    outPieces.clear();
    const double cStart = clipStartMs(source);
    const double cEnd = clipEndMs(source);
    if (cEnd <= startMs || cStart >= endMs) {
        outPieces.push_back(source);
        return true;
    }
    if (cStart >= startMs && cEnd <= endMs) {
        return true;
    }
    if (cStart < startMs && cEnd > endMs) {
        if (hasNonConstantTimeRemap(source)) {
            errOut = "Cannot split a time-remapped clip";
            return false;
        }
        if (isGroupClip(source)) {
            errOut = "Cannot split a group clip";
            return false;
        }
        auto [head, rest] = splitSingleClip(source, startMs, bpm, "shorten", mint.nextId(), mint);
        auto tailPair = splitSingleClip(rest, endMs, bpm, "shorten", mint.nextId(getStringOr(source, "id") + ".tail"), mint);
        outPieces.push_back(std::move(head));
        outPieces.push_back(std::move(tailPair.second));
        return true;
    }
    if (cStart < startMs) {
        auto trimmed = trimSingleClip(source, "end", startMs - cEnd, std::nullopt, bpm, errOut);
        if (!trimmed.has_value()) {
            return false;
        }
        outPieces.push_back(std::move(*trimmed));
        return true;
    }
    auto trimmed = trimSingleClip(source, "start", -(endMs - cStart), std::nullopt, bpm, errOut);
    if (!trimmed.has_value()) {
        return false;
    }
    outPieces.push_back(std::move(*trimmed));
    return true;
}

void sortMidiNotes(Ordered& notes) {
    if (!notes.is_array()) {
        return;
    }
    std::vector<Ordered> vec(notes.begin(), notes.end());
    std::stable_sort(vec.begin(), vec.end(), [](const Ordered& a, const Ordered& b) {
        const double ta = getDoubleOr(a, "startTick", 0.0);
        const double tb = getDoubleOr(b, "startTick", 0.0);
        if (ta != tb) {
            return ta < tb;
        }
        const double pa = getDoubleOr(a, "pitch", 0.0);
        const double pb = getDoubleOr(b, "pitch", 0.0);
        if (pa != pb) {
            return pa < pb;
        }
        return getStringOr(a, "id") < getStringOr(b, "id");
    });
    notes = Ordered::array();
    for (auto& n : vec) {
        notes.push_back(std::move(n));
    }
}

void reindexTracks(Ordered& tracks) {
    if (!tracks.is_array()) {
        return;
    }
    for (std::size_t i = 0; i < tracks.size(); ++i) {
        if (tracks[i].is_object()) {
            tracks[i]["index"] = static_cast<std::int64_t>(i);
        }
    }
}

bool resolveDropOnClips(
    const Ordered& doc,
    const Ordered& clipsIn,
    const std::unordered_set<std::string>& movedIds,
    std::string_view mode,
    const std::unordered_set<std::string>& syncLockOff,
    MintContext& mint,
    Ordered& outClips,
    std::string& errOut) {
    if (mode == "overlap") {
        outClips = clipsIn;
        return true;
    }
    const double bpm = docBpm(doc);
    const auto lockedTracks = lockedTrackIdSet(doc);
    const std::vector<std::string> movedVec(movedIds.begin(), movedIds.end());
    const auto movingIds = expandMoveUnitIds(clipsIn, movedVec, true);

    std::vector<Ordered> movers;
    for (const auto& c : clipsIn) {
        if (movingIds.find(getStringOr(c, "id")) != movingIds.end()) {
            movers.push_back(c);
        }
    }
    if (movers.empty()) {
        outClips = clipsIn;
        return true;
    }

    if (mode == "overwrite") {
        Ordered current = clipsIn;
        for (const auto& m : movers) {
            const double mStart = clipStartMs(m);
            const double mEnd = clipEndMs(m);
            const std::string mTrack = getStringOr(m, "trackId");
            Ordered next = Ordered::array();
            for (const auto& c : current) {
                const std::string cid = getStringOr(c, "id");
                const bool canVictim =
                    movingIds.find(cid) == movingIds.end() &&
                    !isGroupClip(c) &&
                    !getBoolOr(c, "locked", false) &&
                    lockedTracks.find(getStringOr(c, "trackId")) == lockedTracks.end();
                if (canVictim && getStringOr(c, "trackId") == mTrack &&
                    clipEndMs(c) > mStart && clipStartMs(c) < mEnd) {
                    std::vector<Ordered> pieces;
                    if (!clearClipWindow(c, mStart, mEnd, bpm, mint, pieces, errOut)) {
                        return false;
                    }
                    for (auto& piece : pieces) {
                        next.push_back(std::move(piece));
                    }
                } else {
                    next.push_back(c);
                }
            }
            current = std::move(next);
        }
        cleanupOrphanLinks(current);
        outClips = std::move(current);
        return true;
    }

    // mode == "insert"
    double insertMs = std::numeric_limits<double>::infinity();
    double maxEnd = 0.0;
    std::unordered_set<std::string> moverTracks;
    for (const auto& m : movers) {
        insertMs = std::min(insertMs, clipStartMs(m));
        maxEnd = std::max(maxEnd, clipEndMs(m));
        moverTracks.insert(getStringOr(m, "trackId"));
    }
    const double spanMs = maxEnd - insertMs;
    if (spanMs <= 0.0) {
        outClips = clipsIn;
        return true;
    }

    Ordered next = Ordered::array();
    for (const auto& c : clipsIn) {
        const std::string cid = getStringOr(c, "id");
        const std::string tid = getStringOr(c, "trackId");
        const bool isMover = movingIds.find(cid) != movingIds.end();
        const bool locked = getBoolOr(c, "locked", false) || lockedTracks.find(tid) != lockedTracks.end();
        const bool synced = moverTracks.find(tid) != moverTracks.end() ||
                            syncLockOff.find(tid) == syncLockOff.end();
        if (isMover || locked || !synced) {
            next.push_back(c);
            continue;
        }
        const double cs = clipStartMs(c);
        const double ce = clipEndMs(c);
        if (moverTracks.find(tid) != moverTracks.end() && cs < insertMs && ce > insertMs && !isGroupClip(c)) {
            if (hasNonConstantTimeRemap(c)) {
                errOut = "Cannot split a time-remapped clip during insert";
                return false;
            }
            auto [left, right] = splitSingleClip(c, insertMs, bpm, "shorten", mint.nextId(cid + ".right"), mint);
            right["startMs"] = clipStartMs(right) + spanMs;
            next.push_back(std::move(left));
            next.push_back(std::move(right));
        } else if (cs >= insertMs) {
            Ordered shifted = c;
            shifted["startMs"] = cs + spanMs;
            next.push_back(std::move(shifted));
        } else {
            next.push_back(c);
        }
    }
    outClips = std::move(next);
    return true;
}

// ── 1. Clip Timing, Trim, Split, Ripple, Slide, Slip, Drop & Range Handlers ─

OpExecResult opMoveClips(Ordered& doc, const Ordered& op, std::string_view /*idSeed*/, std::uint64_t /*batchOpIndex*/) {
    std::unordered_set<std::string> untargeted;
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "untargetedTrackIds", untargeted, trErrCode, trErrMsg) ||
        !resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }

    const Ordered* deltaVal = findField(op, "deltaMs");
    const Ordered* framesVal = findField(op, "frames");
    const Ordered* toTrackVal = findField(op, "toTrackId");
    if ((deltaVal != nullptr) == (framesVal != nullptr)) {
        return makeOpError("invalid_argument", "moveClips requires exactly one of deltaMs or frames");
    }
    if (framesVal != nullptr && toTrackVal != nullptr) {
        return makeOpError("invalid_argument", "moveClips forbids toTrackId when frames is set");
    }

    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    std::string selErrCode;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr, &selErrCode)) {
        return makeOpError(selErrCode, selErr);
    }

    double deltaMs = 0.0;
    std::int64_t frames = 0;
    if (deltaVal != nullptr) {
        if (!isFiniteNumber(*deltaVal)) {
            return makeOpError("invalid_argument", "moveClips.deltaMs must be a finite number");
        }
        deltaMs = deltaVal->get<double>();
    } else {
        if (!isSignedInt(*framesVal, frames)) {
            return makeOpError("invalid_argument", "moveClips.frames must be an integer");
        }
    }

    std::string toTrackId;
    if (toTrackVal != nullptr) {
        if (!toTrackVal->is_string()) {
            return makeOpError("invalid_argument", "moveClips.toTrackId must be a string");
        }
        toTrackId = toTrackVal->get<std::string>();
    }

    const bool linked = getBoolOr(op, "linked", true);
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto primaryIdx = findClipIndex(clips, primaryId);
    if (!primaryIdx.ok()) {
        return makeClipIndexError(primaryIdx, primaryId, "Clip not found: " + primaryId);
    }

    if (framesVal != nullptr) {
        const double start = clipStartMs(clips[primaryIdx.index]);
        deltaMs = frameStepMs(start, frames, docFps(doc)) - start;
    }

    if (!toTrackId.empty()) {
        const Ordered& tracks = ensureArrayField(doc, "tracks");
        const auto targetTrackIdx = findTrackIndex(tracks, toTrackId);
        if (!targetTrackIdx.ok()) {
            return makeTrackIndexError(targetTrackIdx, toTrackId, "Target track not found: " + toTrackId);
        }
        const Ordered& targetTrack = tracks[targetTrackIdx.index];
        if (getBoolOr(targetTrack, "locked", false)) {
            return makeOpError("conflict", "Target track is locked");
        }
        toTrackId = getStringOr(targetTrack, "id");
        const std::string mediaType = getStringOr(clips[primaryIdx.index], "mediaType");
        if (!mediaType.empty() && !clipFitsTrack(mediaType, getStringOr(targetTrack, "type"))) {
            return makeOpError("invalid_argument", "Clip mediaType does not fit target track");
        }
    }

    std::vector<std::string> editableRoots;
    for (const auto& sid : selectedIds) {
        const auto idx = findClipIndex(clips, sid);
        if (idx.ambiguous()) {
            return makeClipIndexError(idx, sid);
        }
        if (idx.ok() && !isClipLocked(doc, clips[idx.index])) {
            editableRoots.push_back(getStringOr(clips[idx.index], "id"));
        }
    }
    if (editableRoots.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const auto moving = expandMoveUnitIds(clips, editableRoots, linked);
    double minStart = std::numeric_limits<double>::infinity();
    for (const auto& c : clips) {
        if (moving.find(getStringOr(c, "id")) != moving.end()) {
            if (isClipLocked(doc, c)) {
                return OpExecResult{true, false, {}, {}, Ordered::object()};
            }
            minStart = std::min(minStart, clipStartMs(c));
        }
    }
    const double appliedDelta = std::max(deltaMs, -minStart);

    bool changed = false;
    for (auto& c : clips) {
        const std::string cid = getStringOr(c, "id");
        if (moving.find(cid) == moving.end()) {
            continue;
        }
        const double oldStart = clipStartMs(c);
        const double nextStart = std::max(0.0, oldStart + appliedDelta);
        if (nextStart != oldStart) {
            c["startMs"] = nextStart;
            changed = true;
        }
        if (cid == getStringOr(clips[primaryIdx.index], "id") && !toTrackId.empty() &&
            getStringOr(c, "trackId") != toTrackId) {
            c["trackId"] = toTrackId;
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opTrimClipImpl(Ordered& doc, const Ordered& op, bool ripple) {
    const std::string rawClipId = getStringOr(op, "clipId");
    const std::string edge = getStringOr(op, "edge");
    const Ordered* deltaVal = findField(op, "deltaMs");
    if (rawClipId.empty() || (edge != "start" && edge != "end") ||
        deltaVal == nullptr || !isFiniteNumber(*deltaVal)) {
        return makeOpError("invalid_argument", "trimClip requires clipId, edge ('start'|'end'), and finite deltaMs");
    }

    std::optional<double> maxSource;
    if (const Ordered* maxVal = findField(op, "maxSourceDurationMs")) {
        if (!isNonNegativeNumber(*maxVal)) {
            return makeOpError("invalid_argument", "maxSourceDurationMs must be a non-negative number");
        }
        maxSource = maxVal->get<double>();
    }
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawClipId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawClipId, "Clip not found: " + rawClipId);
    }
    if (isClipLocked(doc, clips[idx.index])) {
        return makeOpError("conflict", "Clip or track is locked");
    }

    const double deltaMs = deltaVal->get<double>();
    const bool linked = getBoolOr(op, "linked", true);
    const double bpm = docBpm(doc);
    const Ordered original = clips[idx.index];
    const std::string clipId = getStringOr(original, "id");
    const std::string linkId = linked ? getStringOr(original, "linkId") : std::string{};
    const double oldEnd = clipEndMs(original);
    const double oldStart = clipStartMs(original);

    std::string err;
    auto trimmedPrimary = trimSingleClip(original, edge, deltaMs, maxSource, bpm, err);
    if (!trimmedPrimary.has_value()) {
        return makeOpError("invalid_argument", err);
    }

    Ordered workingClips = clips;
    workingClips[idx.index] = *trimmedPrimary;

    std::unordered_set<std::string> touchedIds{clipId};
    std::unordered_set<std::string> touchedTracks{getStringOr(original, "trackId")};

    if (isGroupClip(original)) {
        const auto descendants = groupDescendantIds(clips, clipId);
        const double gStart = clipStartMs(*trimmedPrimary);
        const double gEnd = clipEndMs(*trimmedPrimary);
        for (std::size_t i = 0; i < workingClips.size(); ++i) {
            const std::string cid = getStringOr(workingClips[i], "id");
            if (i == idx.index || descendants.find(cid) == descendants.end()) {
                continue;
            }
            const bool needStartTrim = clipStartMs(workingClips[i]) < gStart;
            const bool needEndTrim = clipEndMs(workingClips[i]) > gEnd;
            if (!needStartTrim && !needEndTrim) {
                touchedIds.insert(cid);
                continue;
            }
            if (isClipLocked(doc, workingClips[i])) {
                return makeOpError("conflict", "Group contains locked child clip that would be trimmed");
            }
            Ordered child = workingClips[i];
            std::string childErr;
            if (needStartTrim) {
                auto t = trimSingleClip(child, "start", clipStartMs(child) - gStart, std::nullopt, bpm, childErr);
                if (!t.has_value()) {
                    return makeOpError("invalid_argument", childErr);
                }
                child = std::move(*t);
            }
            if (clipEndMs(child) > gEnd) {
                auto t = trimSingleClip(child, "end", gEnd - clipEndMs(child), std::nullopt, bpm, childErr);
                if (!t.has_value()) {
                    return makeOpError("invalid_argument", childErr);
                }
                child = std::move(*t);
            }
            workingClips[i] = std::move(child);
            touchedIds.insert(cid);
        }
    } else if (!linkId.empty()) {
        for (std::size_t i = 0; i < workingClips.size(); ++i) {
            if (i == idx.index) {
                continue;
            }
            if (getStringOr(workingClips[i], "linkId") == linkId) {
                if (isClipLocked(doc, workingClips[i])) {
                    return makeOpError("conflict", "Linked sibling clip is locked");
                }
                auto t = trimSingleClip(workingClips[i], edge, deltaMs, std::nullopt, bpm, err);
                if (!t.has_value()) {
                    return makeOpError("invalid_argument", err);
                }
                touchedIds.insert(getStringOr(workingClips[i], "id"));
                touchedTracks.insert(getStringOr(workingClips[i], "trackId"));
                workingClips[i] = std::move(*t);
            }
        }
    }

    if (ripple && deltaMs != 0.0) {
        const auto lockedTracks = lockedTrackIdSet(doc);
        const double pivotMs = (edge == "end") ? oldEnd : oldStart;
        if (edge == "start") {
            // Keep head anchored at oldStart and ripple everything downstream by deltaMs.
            for (std::size_t i = 0; i < workingClips.size(); ++i) {
                const std::string cid = getStringOr(workingClips[i], "id");
                if (touchedIds.find(cid) != touchedIds.end()) {
                    workingClips[i]["startMs"] = std::max(0.0, clipStartMs(workingClips[i]) + deltaMs);
                }
            }
        }
        for (std::size_t i = 0; i < workingClips.size(); ++i) {
            const std::string cid = getStringOr(workingClips[i], "id");
            if (touchedIds.find(cid) != touchedIds.end()) {
                continue;
            }
            const std::string tid = getStringOr(workingClips[i], "trackId");
            if (lockedTracks.find(tid) != lockedTracks.end() || getBoolOr(workingClips[i], "locked", false)) {
                continue;
            }
            const bool synced = touchedTracks.find(tid) != touchedTracks.end() ||
                                syncLockOff.find(tid) == syncLockOff.end();
            if (!synced) {
                continue;
            }
            const double cs = clipStartMs(workingClips[i]);
            if (cs >= pivotMs - kTouchMs) {
                workingClips[i]["startMs"] = std::max(0.0, cs + deltaMs);
            }
        }
    }

    const bool changed = (workingClips != clips);
    if (changed) {
        clips = std::move(workingClips);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opTrimClip(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    return opTrimClipImpl(doc, op, false);
}

OpExecResult opRippleTrimClip(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    return opTrimClipImpl(doc, op, true);
}

OpExecResult opSplitClips(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string scope = getStringOr(op, "scope");
    const Ordered* atVal = findField(op, "atMs");
    if ((scope != "clip" && scope != "selection" && scope != "all") ||
        atVal == nullptr || !isNonNegativeNumber(*atVal)) {
        return makeOpError("invalid_argument", "splitClips requires scope ('clip'|'selection'|'all') and non-negative atMs");
    }
    const double atMs = atVal->get<double>();
    std::string crossing = "shorten";
    if (const Ordered* crossVal = findField(op, "crossing")) {
        if (!crossVal->is_string() || (*crossVal != "shorten" && *crossVal != "split")) {
            return makeOpError("invalid_argument", "splitClips.crossing must be 'shorten' or 'split'");
        }
        crossing = crossVal->get<std::string>();
    }
    std::unordered_set<std::string> untargeted;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "untargetedTrackIds", untargeted, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const std::vector<std::string> allIds = collectRowIds(clips);
    std::unordered_set<std::string> targets;

    if (scope == "clip") {
        if (hasKey(op, "selectedIds") || !hasKey(op, "clipId") || !isNonEmptyString(op.at("clipId"))) {
            return makeOpError("invalid_argument", "splitClips scope='clip' requires clipId and forbids selectedIds");
        }
        const std::string rawClipId = op.at("clipId").get<std::string>();
        const auto resolved = resolveIdInListStatus(rawClipId, allIds);
        if (resolved.status == IdResolveStatus::Ambiguous) {
            return makeOpError("ambiguous_id", "Ambiguous clip ID prefix: " + rawClipId);
        }
        if (resolved.status != IdResolveStatus::Ok) {
            return makeOpError("not_found", "Clip not found for splitClips");
        }
        targets.insert(resolved.id);
    } else if (scope == "selection") {
        if (hasKey(op, "clipId") || !hasKey(op, "selectedIds")) {
            return makeOpError("invalid_argument", "splitClips scope='selection' requires selectedIds and forbids clipId");
        }
        std::vector<std::string> sel;
        if (!readUniqueStringArray(op.at("selectedIds"), sel, false)) {
            return makeOpError("invalid_argument", "splitClips.selectedIds must be non-empty unique strings");
        }
        for (const auto& s : sel) {
            const auto r = resolveIdInListStatus(s, allIds);
            if (r.status == IdResolveStatus::Ambiguous) {
                return makeOpError("ambiguous_id", "Ambiguous clip ID prefix in splitClips.selectedIds: " + s);
            }
            if (r.status == IdResolveStatus::Ok) {
                targets.insert(r.id);
            }
        }
    } else {
        if (hasKey(op, "clipId") || hasKey(op, "selectedIds")) {
            return makeOpError("invalid_argument", "splitClips scope='all' forbids clipId and selectedIds");
        }
        for (const auto& c : clips) {
            const std::string tid = getStringOr(c, "trackId");
            if (untargeted.find(tid) == untargeted.end()) {
                targets.insert(getStringOr(c, "id"));
            }
        }
    }

    const bool linked = getBoolOr(op, "linked", true);
    if (linked && scope != "all") {
        std::vector<std::string> rootVec(targets.begin(), targets.end());
        targets = expandMoveUnitIds(clips, rootVec, true);
    }

    const double bpm = docBpm(doc);
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::unordered_map<std::string, std::pair<std::string, std::string>> splitLinkPairs;

    Ordered nextClips = Ordered::array();
    bool changed = false;
    std::size_t splitCount = 0;

    for (const auto& c : clips) {
        const std::string cid = getStringOr(c, "id");
        const double cs = clipStartMs(c);
        const double ce = clipEndMs(c);
        if (targets.find(cid) != targets.end() &&
            !isGroupClip(c) &&
            !isClipLocked(doc, c) &&
            !hasNonConstantTimeRemap(c) &&
            cs < atMs && atMs < ce) {
            const std::string mapKey = (splitCount == 0U) ? std::string("clip") : (cid + ".right");
            std::string rightId = mint.nextId(mapKey);
            if (idExistsInArray(clips, rightId) || idExistsInArray(nextClips, rightId)) {
                return makeOpError("duplicate_id", "Minted clip ID already exists: " + rightId);
            }
            if (splitCount == 0U) {
                mint.idMap[cid + ".right"] = rightId;
            }
            ++splitCount;
            auto [left, right] = splitSingleClip(c, atMs, bpm, crossing, std::move(rightId), mint);

            const std::string lid = getStringOr(c, "linkId");
            if (!lid.empty()) {
                auto it = splitLinkPairs.find(lid);
                if (it == splitLinkPairs.end()) {
                    std::string leftLink = mint.nextId("link." + lid + ".left");
                    std::string rightLink = mint.nextId("link." + lid + ".right");
                    it = splitLinkPairs.emplace(lid, std::make_pair(std::move(leftLink), std::move(rightLink))).first;
                }
                left["linkId"] = it->second.first;
                right["linkId"] = it->second.second;
            }
            nextClips.push_back(std::move(left));
            nextClips.push_back(std::move(right));
            changed = true;
        } else {
            nextClips.push_back(c);
        }
    }

    if (changed) {
        cleanupOrphanLinks(nextClips);
        clips = std::move(nextClips);
    }
    return OpExecResult{true, changed, {}, {}, std::move(mint.idMap)};
}

OpExecResult opDeleteClipsImpl(Ordered& doc, const Ordered& op, bool ripple) {
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    std::string selErrCode;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr, &selErrCode)) {
        return makeOpError(selErrCode, selErr);
    }

    const bool linked = getBoolOr(op, "linked", true);
    Ordered& clips = ensureArrayField(doc, "clips");

    // Collect explicit roots (without expanding groups into children!).
    std::unordered_set<std::string> explicitTargets;
    for (const auto& sid : selectedIds) {
        const auto idx = findClipIndex(clips, sid);
        if (idx.ambiguous()) {
            return makeClipIndexError(idx, sid);
        }
        if (idx.ok()) {
            explicitTargets.insert(getStringOr(clips[idx.index], "id"));
        }
    }
    if (explicitTargets.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    // Expand linked siblings ONLY (never descend into group children).
    std::unordered_set<std::string> toRemove = explicitTargets;
    if (linked) {
        std::unordered_set<std::string> linkIds;
        for (const auto& c : clips) {
            if (explicitTargets.find(getStringOr(c, "id")) != explicitTargets.end()) {
                const std::string lid = getStringOr(c, "linkId");
                if (!lid.empty()) {
                    linkIds.insert(lid);
                }
            }
        }
        if (!linkIds.empty()) {
            for (const auto& c : clips) {
                const std::string lid = getStringOr(c, "linkId");
                if (!lid.empty() && linkIds.find(lid) != linkIds.end()) {
                    toRemove.insert(getStringOr(c, "id"));
                }
            }
        }
    }

    // Preflight locks on all clips to be deleted and record deleted group parents.
    std::unordered_map<std::string, std::string> deletedGroupParent;
    for (const auto& c : clips) {
        const std::string cid = getStringOr(c, "id");
        if (toRemove.find(cid) != toRemove.end()) {
            if (isClipLocked(doc, c)) {
                return makeOpError("conflict", "Cannot delete locked clip: " + cid);
            }
            if (isGroupClip(c)) {
                deletedGroupParent.emplace(cid, getStringOr(c, "parentId"));
            }
        }
    }

    // Preflight direct children of deleted groups that are NOT being deleted:
    // they must be ungrouped/reparented, so reject if any such child is locked.
    for (const auto& c : clips) {
        const std::string cid = getStringOr(c, "id");
        if (toRemove.find(cid) != toRemove.end()) {
            continue;
        }
        const std::string pid = getStringOr(c, "parentId");
        if (!pid.empty() && deletedGroupParent.find(pid) != deletedGroupParent.end()) {
            if (isClipLocked(doc, c)) {
                return makeOpError("conflict", "Cannot delete group with locked child clip: " + cid);
            }
        }
    }

    // Resolve surviving parentId walking through any chain of deleted groups.
    const auto resolveSurvivingParent = [&](std::string pid) -> std::string {
        std::unordered_set<std::string> visited;
        while (!pid.empty() && visited.insert(pid).second) {
            const auto it = deletedGroupParent.find(pid);
            if (it == deletedGroupParent.end()) {
                return pid;
            }
            pid = it->second;
        }
        return {};
    };

    struct Span {
        double startMs;
        double endMs;
    };
    std::vector<Span> removedSpans;
    std::unordered_set<std::string> affectedTracks;
    Ordered remaining = Ordered::array();

    for (const auto& c : clips) {
        const std::string cid = getStringOr(c, "id");
        if (toRemove.find(cid) != toRemove.end()) {
            removedSpans.push_back({clipStartMs(c), clipEndMs(c)});
            affectedTracks.insert(getStringOr(c, "trackId"));
        } else {
            Ordered copy = c;
            const std::string pid = getStringOr(copy, "parentId");
            if (!pid.empty() && deletedGroupParent.find(pid) != deletedGroupParent.end()) {
                const std::string nextPid = resolveSurvivingParent(pid);
                if (nextPid.empty()) {
                    copy.erase("parentId");
                } else {
                    copy["parentId"] = nextPid;
                }
            }
            remaining.push_back(std::move(copy));
        }
    }

    if (remaining.size() == clips.size()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    if (ripple && !removedSpans.empty()) {
        std::sort(removedSpans.begin(), removedSpans.end(), [](const Span& a, const Span& b) {
            return a.startMs < b.startMs;
        });
        std::vector<Span> merged;
        for (const auto& s : removedSpans) {
            if (!merged.empty() && s.startMs <= merged.back().endMs) {
                merged.back().endMs = std::max(merged.back().endMs, s.endMs);
            } else {
                merged.push_back(s);
            }
        }
        const auto lockedTracks = lockedTrackIdSet(doc);
        for (auto& c : remaining) {
            const std::string tid = getStringOr(c, "trackId");
            if (lockedTracks.find(tid) != lockedTracks.end() || getBoolOr(c, "locked", false)) {
                continue;
            }
            const bool synced = affectedTracks.find(tid) != affectedTracks.end() ||
                                syncLockOff.find(tid) == syncLockOff.end();
            if (!synced) {
                continue;
            }
            const double cs = clipStartMs(c);
            double shift = 0.0;
            for (const auto& span : merged) {
                if (cs >= span.endMs - kTouchMs) {
                    shift += (span.endMs - span.startMs);
                }
            }
            if (shift > 0.0) {
                c["startMs"] = std::max(0.0, cs - shift);
            }
        }
    }

    cleanupOrphanLinks(remaining);
    clips = std::move(remaining);
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opDeleteClips(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    return opDeleteClipsImpl(doc, op, false);
}

OpExecResult opRippleDeleteClips(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    return opDeleteClipsImpl(doc, op, true);
}

OpExecResult opResolveDropAction(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string mode = getStringOr(op, "mode");
    if (mode != "overwrite" && mode != "insert" && mode != "overlap") {
        return makeOpError("invalid_argument", "resolveDropAction.mode must be 'overwrite', 'insert', or 'overlap'");
    }
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    std::string selErrCode;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr, &selErrCode)) {
        return makeOpError(selErrCode, selErr);
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    std::unordered_set<std::string> moved(selectedIds.begin(), selectedIds.end());
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    Ordered next;
    std::string dropErr;
    if (!resolveDropOnClips(doc, clips, moved, mode, syncLockOff, mint, next, dropErr)) {
        return makeOpError("invalid_argument", dropErr);
    }
    const bool changed = (next != clips);
    if (changed) {
        clips = std::move(next);
    }
    return OpExecResult{true, changed, {}, {}, std::move(mint.idMap)};
}

OpExecResult opRollClipEdge(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string edge = getStringOr(op, "edge");
    const Ordered* deltaVal = findField(op, "deltaMs");
    if (rawId.empty() || (edge != "start" && edge != "end") ||
        deltaVal == nullptr || !isFiniteNumber(*deltaVal)) {
        return makeOpError("invalid_argument", "rollClipEdge requires clipId, edge, and finite deltaMs");
    }
    std::optional<double> maxSource;
    if (const Ordered* maxVal = findField(op, "maxSourceDurationMs")) {
        if (!isNonNegativeNumber(*maxVal)) {
            return makeOpError("invalid_argument", "maxSourceDurationMs must be non-negative");
        }
        maxSource = maxVal->get<double>();
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    if (isClipLocked(doc, clips[idx.index]) || isGroupClip(clips[idx.index])) {
        return makeOpError("conflict", "Clip cannot be rolled");
    }

    const double deltaMs = deltaVal->get<double>();
    if (deltaMs == 0.0) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const Ordered& primary = clips[idx.index];
    const std::string tid = getStringOr(primary, "trackId");
    const double cutTime = (edge == "start") ? clipStartMs(primary) : clipEndMs(primary);

    std::optional<std::size_t> neighbourIdx;
    for (std::size_t i = 0; i < clips.size(); ++i) {
        if (i == idx.index || getStringOr(clips[i], "trackId") != tid ||
            isGroupClip(clips[i]) || isClipLocked(doc, clips[i])) {
            continue;
        }
        if (edge == "start" && std::abs(clipEndMs(clips[i]) - cutTime) <= kTouchMs) {
            neighbourIdx = i;
            break;
        }
        if (edge == "end" && std::abs(clipStartMs(clips[i]) - cutTime) <= kTouchMs) {
            neighbourIdx = i;
            break;
        }
    }
    if (!neighbourIdx.has_value()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const double bpm = docBpm(doc);
    std::string err;
    // deltaMs > 0 moves cut right:
    //  - if edge == "end": primary grows (+deltaMs), neighbour shrinks at start (-deltaMs)
    //  - if edge == "start": primary shrinks at start (-deltaMs), neighbour grows at end (+deltaMs)
    const double primaryDelta = (edge == "end") ? deltaMs : -deltaMs;
    const double neighbourDelta = (edge == "end") ? -deltaMs : deltaMs;
    const std::string_view neighbourEdge = (edge == "end") ? "start" : "end";

    auto nextPrimary = trimSingleClip(primary, edge, primaryDelta, maxSource, bpm, err);
    if (!nextPrimary.has_value()) {
        return makeOpError("invalid_argument", err);
    }
    auto nextNeighbour = trimSingleClip(clips[*neighbourIdx], neighbourEdge, neighbourDelta, std::nullopt, bpm, err);
    if (!nextNeighbour.has_value()) {
        return makeOpError("invalid_argument", err);
    }

    clips[idx.index] = std::move(*nextPrimary);
    clips[*neighbourIdx] = std::move(*nextNeighbour);
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opRateStretchClip(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string edge = getStringOr(op, "edge");
    const Ordered* durVal = findField(op, "durationMs");
    if (rawId.empty() || (edge != "start" && edge != "end") ||
        durVal == nullptr || !isPositiveNumber(*durVal)) {
        return makeOpError("invalid_argument", "rateStretchClip requires clipId, edge, and positive durationMs");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }

    const bool linked = getBoolOr(op, "linked", true);
    const std::string primaryId = getStringOr(clips[idx.index], "id");
    const auto memberIds = expandMoveUnitIds(clips, {primaryId}, linked);

    for (const auto& c : clips) {
        if (memberIds.find(getStringOr(c, "id")) != memberIds.end()) {
            if (isGroupClip(c) || hasNonConstantTimeRemap(c) || isClipLocked(doc, c)) {
                return OpExecResult{true, false, {}, {}, Ordered::object()};
            }
        }
    }

    double maxRatio = std::numeric_limits<double>::infinity();
    for (const auto& m : clips) {
        if (memberIds.find(getStringOr(m, "id")) == memberIds.end()) {
            continue;
        }
        const double mStart = clipStartMs(m);
        const double mDur = clipDurationMs(m);
        const double mEnd = mStart + mDur;
        double roomMs = (edge == "start") ? mEnd : std::numeric_limits<double>::infinity();
        for (const auto& other : clips) {
            if (getStringOr(other, "trackId") != getStringOr(m, "trackId") ||
                memberIds.find(getStringOr(other, "id")) != memberIds.end()) {
                continue;
            }
            if (edge == "end" && clipStartMs(other) >= mEnd) {
                roomMs = std::min(roomMs, clipStartMs(other) - mStart);
            } else if (edge == "start" && clipEndMs(other) <= mStart) {
                roomMs = std::min(roomMs, mEnd - clipEndMs(other));
            }
        }
        maxRatio = std::min(maxRatio, std::max(1.0, roomMs / std::max(1e-9, mDur)));
    }

    const double primarySpeed = sourceRate(clips[idx.index]);
    const double minRatio = primarySpeed / kRateStretchMaxSpeed;
    const double ratioCap = std::min(maxRatio, primarySpeed / kRateStretchMinSpeed);
    const double wantedRatio = durVal->get<double>() / std::max(1e-9, clipDurationMs(clips[idx.index]));
    const double ratio = std::min(ratioCap, std::max(minRatio, wantedRatio));
    if (!std::isfinite(ratio) || std::abs(ratio - 1.0) < 1e-9) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    for (auto& m : clips) {
        if (memberIds.find(getStringOr(m, "id")) == memberIds.end()) {
            continue;
        }
        const double oldRate = sourceRate(m);
        const double newSpeed = oldRate / ratio;
        const double oldDur = clipDurationMs(m);
        const double nextDur = std::max(1.0, oldDur * ratio);
        const double oldStart = clipStartMs(m);
        if (!std::isfinite(newSpeed) || newSpeed <= 0.0 || !std::isfinite(nextDur)) {
            return makeOpError("invalid_argument", "rateStretchClip produced non-finite timing");
        }
        m["speedMultiplier"] = newSpeed;
        m["durationMs"] = nextDur;
        if (edge == "start") {
            m["startMs"] = std::max(0.0, oldStart + oldDur - nextDur);
        }
        if (getBoolOr(m, "speedBaked", false)) {
            m["speedBaked"] = false;
        }
        if (hasKey(m, "loopLengthMs") && isPositiveNumber(m.at("loopLengthMs"))) {
            const double nextLoop = m.at("loopLengthMs").get<double>() * ratio;
            if (!std::isfinite(nextLoop)) {
                return makeOpError("invalid_argument", "rateStretchClip produced non-finite loopLengthMs");
            }
            m["loopLengthMs"] = nextLoop;
        }
        retimeCaptionInPlace(m, 0.0, oldRate / newSpeed);
    }
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opSlideClip(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* deltaVal = findField(op, "deltaMs");
    if (rawId.empty() || deltaVal == nullptr || !isFiniteNumber(*deltaVal)) {
        return makeOpError("invalid_argument", "slideClip requires clipId and finite deltaMs");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }

    const bool linked = getBoolOr(op, "linked", true);
    const std::string primaryId = getStringOr(clips[idx.index], "id");
    const auto memberIds = expandMoveUnitIds(clips, {primaryId}, linked);

    double minDelta = -std::numeric_limits<double>::infinity();
    double maxDelta = std::numeric_limits<double>::infinity();

    struct NeighbourEdit {
        std::size_t index = 0;
        bool head = false;
        bool tail = false;
    };
    std::unordered_map<std::size_t, NeighbourEdit> neighbours;

    for (std::size_t mi = 0; mi < clips.size(); ++mi) {
        const Ordered& m = clips[mi];
        if (memberIds.find(getStringOr(m, "id")) == memberIds.end()) {
            continue;
        }
        if (isGroupClip(m) || hasNonConstantTimeRemap(m) || isClipLocked(doc, m)) {
            return OpExecResult{true, false, {}, {}, Ordered::object()};
        }
        const std::string tid = getStringOr(m, "trackId");
        const double ms = clipStartMs(m);
        const double me = clipEndMs(m);

        std::optional<std::size_t> beforeIdx;
        std::optional<std::size_t> afterIdx;
        double gapStart = 0.0;
        double gapEnd = std::numeric_limits<double>::infinity();

        for (std::size_t oi = 0; oi < clips.size(); ++oi) {
            const Ordered& o = clips[oi];
            if (getStringOr(o, "trackId") != tid ||
                memberIds.find(getStringOr(o, "id")) != memberIds.end() ||
                isGroupClip(o)) {
                continue;
            }
            const double os = clipStartMs(o);
            const double oe = clipEndMs(o);
            if (!beforeIdx.has_value() && std::abs(oe - ms) <= kTouchMs) {
                beforeIdx = oi;
            }
            if (!afterIdx.has_value() && std::abs(os - me) <= kTouchMs) {
                afterIdx = oi;
            }
            if (oe <= ms + kTouchMs) {
                gapStart = std::max(gapStart, oe);
            }
            if (os >= me - kTouchMs) {
                gapEnd = std::min(gapEnd, os);
            }
        }

        if (beforeIdx.has_value()) {
            auto& ne = neighbours[*beforeIdx];
            ne.index = *beforeIdx;
            ne.tail = true;
        } else {
            minDelta = std::max(minDelta, gapStart - ms);
        }
        if (afterIdx.has_value()) {
            auto& ne = neighbours[*afterIdx];
            ne.index = *afterIdx;
            ne.head = true;
        } else {
            maxDelta = std::min(maxDelta, gapEnd - me);
        }
    }

    for (const auto& [ni, ne] : neighbours) {
        const Ordered& nc = clips[ni];
        if (hasNonConstantTimeRemap(nc) || isClipLocked(doc, nc)) {
            return OpExecResult{true, false, {}, {}, Ordered::object()};
        }
        const double rate = sourceRate(nc);
        if (ne.head) {
            minDelta = std::max(minDelta, -getDoubleOr(nc, "inPointMs", 0.0) / rate);
            minDelta = std::max(minDelta, -clipStartMs(nc));
            if (!ne.tail) {
                maxDelta = std::min(maxDelta, clipDurationMs(nc) - kMinNeighbourMs);
            }
        }
        if (ne.tail && !ne.head) {
            minDelta = std::max(minDelta, kMinNeighbourMs - clipDurationMs(nc));
        }
    }

    if (minDelta > maxDelta) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    const double delta = std::min(maxDelta, std::max(minDelta, deltaVal->get<double>()));
    if (delta == 0.0) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const double bpm = docBpm(doc);
    Ordered working = clips;
    for (auto& c : working) {
        if (memberIds.find(getStringOr(c, "id")) != memberIds.end()) {
            c["startMs"] = std::max(0.0, clipStartMs(c) + delta);
        }
    }
    std::string err;
    for (const auto& [ni, ne] : neighbours) {
        if (!ne.head) {
            auto t = trimSingleClip(working[ni], "end", delta, std::nullopt, bpm, err);
            if (!t.has_value()) {
                return OpExecResult{true, false, {}, {}, Ordered::object()};
            }
            working[ni] = std::move(*t);
        } else if (!ne.tail) {
            auto t = trimSingleClip(working[ni], "start", -delta, std::nullopt, bpm, err);
            if (!t.has_value()) {
                return OpExecResult{true, false, {}, {}, Ordered::object()};
            }
            working[ni] = std::move(*t);
        } else {
            const std::string_view growEdge = (delta > 0.0) ? "end" : "start";
            const std::string_view shrinkEdge = (delta > 0.0) ? "start" : "end";
            auto grown = trimSingleClip(working[ni], growEdge, std::abs(delta), std::nullopt, bpm, err);
            if (!grown.has_value()) {
                return OpExecResult{true, false, {}, {}, Ordered::object()};
            }
            auto shrunk = trimSingleClip(*grown, shrinkEdge, -std::abs(delta), std::nullopt, bpm, err);
            if (!shrunk.has_value()) {
                return OpExecResult{true, false, {}, {}, Ordered::object()};
            }
            working[ni] = std::move(*shrunk);
        }
    }

    clips = std::move(working);
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opSlipClip(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* deltaVal = findField(op, "sourceDeltaMs");
    if (rawId.empty() || deltaVal == nullptr || !isFiniteNumber(*deltaVal)) {
        return makeOpError("invalid_argument", "slipClip requires clipId and finite sourceDeltaMs");
    }
    std::optional<double> maxSource;
    if (const Ordered* maxVal = findField(op, "maxSourceDurationMs")) {
        if (!isNonNegativeNumber(*maxVal)) {
            return makeOpError("invalid_argument", "maxSourceDurationMs must be non-negative");
        }
        maxSource = maxVal->get<double>();
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }

    const double sourceDelta = deltaVal->get<double>();
    if (sourceDelta == 0.0) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const bool linked = getBoolOr(op, "linked", true);
    const auto memberIds = expandMoveUnitIds(clips, {getStringOr(clips[idx.index], "id")}, linked);
    Ordered working = clips;

    for (auto& c : working) {
        if (memberIds.find(getStringOr(c, "id")) == memberIds.end()) {
            continue;
        }
        if (isClipLocked(doc, c) || isGroupClip(c) || hasNonConstantTimeRemap(c)) {
            return makeOpError("conflict", "Clip cannot be slipped");
        }
        const double rate = sourceRate(c);
        const double inMs = getDoubleOr(c, "inPointMs", 0.0);
        const double outMs = hasKey(c, "outPointMs")
                                 ? getDoubleOr(c, "outPointMs", 0.0)
                                 : inMs + clipDurationMs(c) * rate;
        const double nextIn = inMs + sourceDelta;
        const double nextOut = outMs + sourceDelta;
        if (nextIn < -kSourceBoundToleranceMs) {
            return makeOpError("invalid_argument", "slipClip cannot move before source start");
        }
        if (maxSource.has_value() && nextOut > *maxSource + kSourceBoundToleranceMs) {
            return makeOpError("invalid_argument", "slipClip cannot move beyond source duration");
        }
        c["inPointMs"] = std::max(0.0, nextIn);
        c["outPointMs"] = nextOut;
        retimeCaptionInPlace(c, -sourceDelta / rate, 1.0);
    }

    clips = std::move(working);
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opCloseGapAt(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawTrackId = getStringOr(op, "trackId");
    const Ordered* timeVal = findField(op, "timeMs");
    if (rawTrackId.empty() || timeVal == nullptr || !isNonNegativeNumber(*timeVal)) {
        return makeOpError("invalid_argument", "closeGapAt requires trackId and non-negative timeMs");
    }
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }

    const Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto trackIdx = findTrackIndex(tracks, rawTrackId);
    if (!trackIdx.ok()) {
        return makeTrackIndexError(trackIdx, rawTrackId, "Track not found: " + rawTrackId);
    }
    const std::string trackId = getStringOr(tracks[trackIdx.index], "id");
    if (getBoolOr(tracks[trackIdx.index], "locked", false)) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const double timeMs = timeVal->get<double>();
    Ordered& clips = ensureArrayField(doc, "clips");

    double prevEnd = 0.0;
    double nextStart = std::numeric_limits<double>::infinity();
    for (const auto& c : clips) {
        if (getStringOr(c, "trackId") != trackId || isGroupClip(c)) {
            continue;
        }
        const double cs = clipStartMs(c);
        const double ce = clipEndMs(c);
        if (cs <= timeMs && ce > timeMs) {
            // Point is inside a clip, not a gap.
            return OpExecResult{true, false, {}, {}, Ordered::object()};
        }
        if (ce <= timeMs) {
            prevEnd = std::max(prevEnd, ce);
        }
        if (cs >= timeMs) {
            nextStart = std::min(nextStart, cs);
        }
    }

    if (!std::isfinite(nextStart) || nextStart <= prevEnd) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    const double gapMs = nextStart - prevEnd;
    const auto lockedTracks = lockedTrackIdSet(doc);

    bool changed = false;
    for (auto& c : clips) {
        const std::string tid = getStringOr(c, "trackId");
        if (lockedTracks.find(tid) != lockedTracks.end() || getBoolOr(c, "locked", false)) {
            continue;
        }
        const bool synced = (tid == trackId) || (syncLockOff.find(tid) == syncLockOff.end());
        if (!synced) {
            continue;
        }
        const double cs = clipStartMs(c);
        if (cs >= nextStart - kTouchMs) {
            c["startMs"] = std::max(0.0, cs - gapMs);
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opRemoveRange(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const Ordered* startVal = findField(op, "startMs");
    const Ordered* endVal = findField(op, "endMs");
    if (startVal == nullptr || endVal == nullptr ||
        !isNonNegativeNumber(*startVal) || !isNonNegativeNumber(*endVal) ||
        endVal->get<double>() <= startVal->get<double>()) {
        return makeOpError("invalid_argument", "removeRange requires 0 <= startMs < endMs");
    }
    std::unordered_set<std::string> untargeted;
    std::unordered_set<std::string> syncLockOff;
    std::unordered_set<std::string> joinFadeTracks;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "untargetedTrackIds", untargeted, trErrCode, trErrMsg) ||
        !resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg) ||
        !resolveOptionalTrackIdSet(doc, op, "joinFadeTrackIds", joinFadeTracks, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }
    double joinFadeMs = 0.0;
    if (const Ordered* jfVal = findField(op, "joinFadeMs")) {
        if (!isNonNegativeNumber(*jfVal)) {
            return makeOpError("invalid_argument", "removeRange.joinFadeMs must be non-negative");
        }
        joinFadeMs = jfVal->get<double>();
    }

    const double startMs = startVal->get<double>();
    const double endMs = endVal->get<double>();
    const double spanMs = endMs - startMs;
    const bool ripple = getBoolOr(op, "ripple", true);
    const double bpm = docBpm(doc);
    const auto lockedTracks = lockedTrackIdSet(doc);

    Ordered& clips = ensureArrayField(doc, "clips");
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};

    Ordered next = Ordered::array();
    for (const auto& c : clips) {
        const std::string tid = getStringOr(c, "trackId");
        const bool locked = getBoolOr(c, "locked", false) || lockedTracks.find(tid) != lockedTracks.end();
        const bool targeted = untargeted.find(tid) == untargeted.end();
        if (locked || !targeted || isGroupClip(c)) {
            next.push_back(c);
            continue;
        }
        std::vector<Ordered> pieces;
        std::string clearErr;
        if (!clearClipWindow(c, startMs, endMs, bpm, mint, pieces, clearErr)) {
            return makeOpError("invalid_argument", clearErr);
        }
        for (auto& piece : pieces) {
            next.push_back(std::move(piece));
        }
    }

    if (ripple) {
        for (auto& c : next) {
            const std::string tid = getStringOr(c, "trackId");
            if (lockedTracks.find(tid) != lockedTracks.end() || getBoolOr(c, "locked", false)) {
                continue;
            }
            const bool synced = untargeted.find(tid) == untargeted.end() ||
                                syncLockOff.find(tid) == syncLockOff.end();
            if (!synced) {
                continue;
            }
            const double cs = clipStartMs(c);
            if (cs >= endMs - kTouchMs) {
                c["startMs"] = std::max(0.0, cs - spanMs);
            }
        }
        if (joinFadeMs > 0.0) {
            for (auto& c : next) {
                const std::string tid = getStringOr(c, "trackId");
                if (lockedTracks.find(tid) != lockedTracks.end() || getBoolOr(c, "locked", false)) {
                    continue;
                }
                if (!joinFadeTracks.empty() && joinFadeTracks.find(tid) == joinFadeTracks.end()) {
                    continue;
                }
                if (std::abs(clipEndMs(c) - startMs) <= kTouchMs) {
                    c["fadeOutMs"] = std::min(joinFadeMs, clipDurationMs(c) / 2.0);
                }
                if (std::abs(clipStartMs(c) - startMs) <= kTouchMs) {
                    c["fadeInMs"] = std::min(joinFadeMs, clipDurationMs(c) / 2.0);
                }
            }
        }
    }

    cleanupOrphanLinks(next);
    const bool changed = (next != clips);
    if (changed) {
        clips = std::move(next);
    }
    return OpExecResult{true, changed, {}, {}, std::move(mint.idMap)};
}

// ── 2. Groups & Linked Clips Handlers ───────────────────────────────────────

OpExecResult opGroupClips(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    std::string selErrCode;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr, &selErrCode)) {
        return makeOpError(selErrCode, selErr);
    }
    Ordered& clips = ensureArrayField(doc, "clips");

    std::vector<std::size_t> memberIndices;
    double minStart = std::numeric_limits<double>::infinity();
    double maxEnd = 0.0;
    std::string firstTrackId;

    for (const auto& sid : selectedIds) {
        const auto idx = findClipIndex(clips, sid);
        if (!idx.ok()) {
            return makeClipIndexError(idx, sid, "Clip not found: " + sid);
        }
        if (isClipLocked(doc, clips[idx.index])) {
            return makeOpError("conflict", "Cannot group locked clip");
        }
        memberIndices.push_back(idx.index);
        minStart = std::min(minStart, clipStartMs(clips[idx.index]));
        maxEnd = std::max(maxEnd, clipEndMs(clips[idx.index]));
        if (firstTrackId.empty()) {
            firstTrackId = getStringOr(clips[idx.index], "trackId");
        }
    }

    if (memberIndices.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    const std::string groupId = mint.nextId("group");
    if (idExistsInArray(clips, groupId)) {
        return makeOpError("duplicate_id", "Minted group ID already exists: " + groupId);
    }

    for (const auto idx : memberIndices) {
        clips[idx]["parentId"] = groupId;
    }

    Ordered groupClip = makeCanonicalClip(
        groupId,
        firstTrackId,
        "Group",
        "group",
        minStart,
        std::max(0.0, maxEnd - minStart),
        "generated",
        "draft");
    std::string valErr;
    if (!validateClipRow(groupClip, valErr)) {
        return makeOpError("invalid_argument", valErr);
    }
    clips.push_back(std::move(groupClip));

    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opUngroupClips(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    std::string selErrCode;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr, &selErrCode)) {
        return makeOpError(selErrCode, selErr);
    }
    Ordered& clips = ensureArrayField(doc, "clips");

    std::unordered_set<std::string> groupIds;
    for (const auto& sid : selectedIds) {
        const auto idx = findClipIndex(clips, sid);
        if (idx.ambiguous()) {
            return makeClipIndexError(idx, sid);
        }
        if (!idx.ok()) {
            continue;
        }
        if (isGroupClip(clips[idx.index])) {
            if (isClipLocked(doc, clips[idx.index])) {
                return makeOpError("conflict", "Cannot ungroup locked group clip");
            }
            groupIds.insert(getStringOr(clips[idx.index], "id"));
        } else {
            const std::string pid = getStringOr(clips[idx.index], "parentId");
            if (!pid.empty()) {
                groupIds.insert(pid);
            }
        }
    }
    if (groupIds.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    // Preflight locks on all groups to remove and all children to reparent.
    for (const auto& c : clips) {
        const std::string cid = getStringOr(c, "id");
        if (groupIds.find(cid) != groupIds.end() && isGroupClip(c) && isClipLocked(doc, c)) {
            return makeOpError("conflict", "Cannot ungroup locked group clip: " + cid);
        }
        const std::string pid = getStringOr(c, "parentId");
        if (!pid.empty() && groupIds.find(pid) != groupIds.end() && isClipLocked(doc, c)) {
            return makeOpError("conflict", "Cannot ungroup group containing locked child clip: " + cid);
        }
    }

    Ordered next = Ordered::array();
    bool changed = false;
    for (auto c : clips) {
        const std::string cid = getStringOr(c, "id");
        if (groupIds.find(cid) != groupIds.end() && isGroupClip(c)) {
            changed = true;
            continue;
        }
        const std::string pid = getStringOr(c, "parentId");
        if (!pid.empty() && groupIds.find(pid) != groupIds.end()) {
            c.erase("parentId");
            changed = true;
        }
        next.push_back(std::move(c));
    }

    if (changed) {
        clips = std::move(next);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opLinkClips(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    std::vector<std::string> rawIds;
    if (!hasKey(op, "clipIds") || !readUniqueStringArray(op.at("clipIds"), rawIds, false)) {
        return makeOpError("invalid_argument", "linkClips requires non-empty unique clipIds");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    std::vector<std::size_t> indices;
    for (const auto& rid : rawIds) {
        const auto idx = findClipIndex(clips, rid);
        if (!idx.ok()) {
            return makeClipIndexError(idx, rid, "Clip not found: " + rid);
        }
        if (isClipLocked(doc, clips[idx.index])) {
            return makeOpError("conflict", "Cannot link locked clip: " + getStringOr(clips[idx.index], "id"));
        }
        indices.push_back(idx.index);
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::string linkId = getStringOr(op, "linkId");
    if (linkId.empty()) {
        linkId = mint.nextId("link");
    } else {
        mint.idMap["link"] = linkId;
    }

    bool changed = false;
    for (const auto idx : indices) {
        if (getStringOr(clips[idx], "linkId") != linkId) {
            clips[idx]["linkId"] = linkId;
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, std::move(mint.idMap)};
}

OpExecResult opUnlinkClips(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* singleVal = findField(op, "clipId");
    const Ordered* listVal = findField(op, "clipIds");
    if (singleVal == nullptr && listVal == nullptr) {
        return makeOpError("invalid_argument", "unlinkClips requires clipId or clipIds");
    }
    std::vector<std::string> targets;
    if (singleVal != nullptr) {
        if (!isNonEmptyString(*singleVal)) {
            return makeOpError("invalid_argument", "unlinkClips.clipId must be non-empty string");
        }
        targets.push_back(singleVal->get<std::string>());
    }
    if (listVal != nullptr) {
        std::vector<std::string> more;
        if (!readUniqueStringArray(*listVal, more, false)) {
            return makeOpError("invalid_argument", "unlinkClips.clipIds must be non-empty unique strings");
        }
        for (auto& s : more) {
            targets.push_back(std::move(s));
        }
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    bool changed = false;
    for (const auto& tid : targets) {
        const auto idx = findClipIndex(clips, tid);
        if (idx.ambiguous()) {
            return makeClipIndexError(idx, tid);
        }
        if (idx.ok() && hasKey(clips[idx.index], "linkId")) {
            clips[idx.index].erase("linkId");
            changed = true;
        }
    }
    if (changed) {
        cleanupOrphanLinks(clips);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

// ── 3. Track Handlers ───────────────────────────────────────────────────────

OpExecResult opCreateTrack(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string type = getStringOr(op, "type");
    if (!isValidTrackType(type)) {
        return makeOpError("invalid_argument", "createTrack.type must be video|audio|overlay|subtitle|midi|chord");
    }
    std::string name;
    if (const Ordered* nameVal = findField(op, "name")) {
        if (!nameVal->is_string()) {
            return makeOpError("invalid_argument", "createTrack.name must be a string");
        }
        name = nameVal->get<std::string>();
    }
    std::optional<std::size_t> atIndex;
    if (const Ordered* idxVal = findField(op, "atIndex")) {
        std::size_t parsedIdx = 0;
        if (!parseNonNegativeIndex(*idxVal, parsedIdx)) {
            return makeOpError("invalid_argument", "createTrack.atIndex must be a representable non-negative integer");
        }
        atIndex = parsedIdx;
    }

    Ordered& tracks = ensureArrayField(doc, "tracks");
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::string trackId;
    if (const Ordered* explicitId = findField(op, "trackId")) {
        if (!isNonEmptyString(*explicitId)) {
            return makeOpError("invalid_argument", "createTrack.trackId must be a non-empty string");
        }
        trackId = explicitId->get<std::string>();
        mint.idMap["track"] = trackId;
    } else {
        trackId = mint.nextId("track");
    }
    if (idExistsInArray(tracks, trackId)) {
        return makeOpError("duplicate_id", "Track ID already exists: " + trackId);
    }

    Ordered track = Ordered::object();
    track["id"] = trackId;
    track["name"] = name;
    track["type"] = type;
    track["index"] = static_cast<std::int64_t>(tracks.size());
    track["visible"] = true;
    track["locked"] = false;

    const std::size_t insertPos = atIndex.has_value() ? std::min(*atIndex, tracks.size()) : tracks.size();
    Ordered nextTracks = Ordered::array();
    for (std::size_t i = 0; i < tracks.size(); ++i) {
        if (i == insertPos) {
            nextTracks.push_back(track);
        }
        nextTracks.push_back(tracks[i]);
    }
    if (insertPos >= tracks.size()) {
        nextTracks.push_back(std::move(track));
    }
    reindexTracks(nextTracks);
    tracks = std::move(nextTracks);
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opSetTrack(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "trackId");
    const std::string prop = getStringOr(op, "property");
    const Ordered* val = findField(op, "value");
    if (rawId.empty() || val == nullptr) {
        return makeOpError("invalid_argument", "setTrack requires trackId, property, and value");
    }
    if (prop == "name") {
        if (!val->is_string()) {
            return makeOpError("invalid_argument", "setTrack property='name' requires string value");
        }
    } else if (prop == "heightPx") {
        if (!isFiniteNumber(*val)) {
            return makeOpError("invalid_argument", "setTrack property='heightPx' requires finite number value");
        }
    } else if (prop == "visible" || prop == "locked" || prop == "muted" || prop == "solo") {
        if (!val->is_boolean()) {
            return makeOpError("invalid_argument", "setTrack boolean property requires boolean value");
        }
    } else {
        return makeOpError("invalid_argument", "Unsupported setTrack property: " + prop);
    }

    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }
    const auto existing = tracks[idx.index].find(prop);
    if (existing != tracks[idx.index].end() && *existing == *val) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    tracks[idx.index][prop] = *val;
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opDuplicateTrack(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "trackId");
    if (rawId.empty()) {
        return makeOpError("invalid_argument", "duplicateTrack requires trackId");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    const Ordered& sourceTrack = tracks[idx.index];
    const std::string sourceTrackId = getStringOr(sourceTrack, "id");
    const std::string newTrackId = mint.nextId("track");

    Ordered clonedTrack = sourceTrack;
    clonedTrack["id"] = newTrackId;
    if (hasKey(clonedTrack, "effects") && clonedTrack["effects"].is_array()) {
        for (auto& eff : clonedTrack["effects"]) {
            if (eff.is_object()) {
                eff["id"] = mint.nextId();
            }
        }
    }

    Ordered nextTracks = Ordered::array();
    for (std::size_t i = 0; i < tracks.size(); ++i) {
        nextTracks.push_back(tracks[i]);
        if (i == idx.index) {
            nextTracks.push_back(std::move(clonedTrack));
        }
    }
    reindexTracks(nextTracks);
    tracks = std::move(nextTracks);

    Ordered& clips = ensureArrayField(doc, "clips");
    std::unordered_map<std::string, std::string> clipIdRemap;
    std::unordered_map<std::string, std::size_t> linkCounts;
    std::vector<Ordered> clonedClips;

    for (const auto& c : clips) {
        if (getStringOr(c, "trackId") != sourceTrackId) {
            continue;
        }
        Ordered copy = c;
        const std::string oldCid = getStringOr(c, "id");
        const std::string newCid = mint.nextId(oldCid);
        clipIdRemap[oldCid] = newCid;
        copy["id"] = newCid;
        copy["trackId"] = newTrackId;
        const std::string lid = getStringOr(copy, "linkId");
        if (!lid.empty()) {
            linkCounts[lid] += 1U;
        }
        clonedClips.push_back(std::move(copy));
    }

    std::unordered_map<std::string, std::string> linkRemap;
    for (auto& c : clonedClips) {
        const std::string pid = getStringOr(c, "parentId");
        if (!pid.empty()) {
            const auto it = clipIdRemap.find(pid);
            if (it != clipIdRemap.end()) {
                c["parentId"] = it->second;
            } else {
                c.erase("parentId");
            }
        }
        const std::string lid = getStringOr(c, "linkId");
        if (!lid.empty() && linkCounts[lid] >= 2U) {
            auto it = linkRemap.find(lid);
            if (it == linkRemap.end()) {
                it = linkRemap.emplace(lid, mint.nextId()).first;
            }
            c["linkId"] = it->second;
        } else {
            c.erase("linkId");
        }
        clips.push_back(std::move(c));
    }

    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opRemoveTrack(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "trackId");
    if (rawId.empty()) {
        return makeOpError("invalid_argument", "removeTrack requires trackId");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }
    if (getBoolOr(tracks[idx.index], "locked", false)) {
        return makeOpError("conflict", "Cannot remove locked track: " + getStringOr(tracks[idx.index], "id"));
    }
    const std::string trackId = getStringOr(tracks[idx.index], "id");

    // Preflight clip locks on the track being removed.
    std::unordered_set<std::string> deletedClipIds;
    if (const Ordered* clipsPtr = findField(doc, "clips"); clipsPtr != nullptr && clipsPtr->is_array()) {
        for (const auto& c : *clipsPtr) {
            if (getStringOr(c, "trackId") == trackId) {
                if (getBoolOr(c, "locked", false)) {
                    return makeOpError("conflict", "Cannot remove track containing locked clip: " + getStringOr(c, "id"));
                }
                deletedClipIds.insert(getStringOr(c, "id"));
            }
        }
    }

    Ordered nextTracks = Ordered::array();
    for (std::size_t i = 0; i < tracks.size(); ++i) {
        if (i != idx.index) {
            nextTracks.push_back(tracks[i]);
        }
    }
    reindexTracks(nextTracks);
    tracks = std::move(nextTracks);

    // Remove mediaTracks owned by deleted clips.
    std::unordered_set<std::string> removedMediaTrackIds;
    if (auto mtIt = doc.find("mediaTracks"); mtIt != doc.end() && mtIt->is_array()) {
        Ordered nextMt = Ordered::array();
        for (const auto& mt : *mtIt) {
            const std::string ownerId = getStringOr(mt, "clipId");
            if (!ownerId.empty() && deletedClipIds.find(ownerId) != deletedClipIds.end()) {
                const std::string mtId = getStringOr(mt, "id");
                if (!mtId.empty()) {
                    removedMediaTrackIds.insert(mtId);
                }
                continue;
            }
            nextMt.push_back(mt);
        }
        *mtIt = std::move(nextMt);
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    Ordered nextClips = Ordered::array();
    for (const auto& c : clips) {
        if (deletedClipIds.find(getStringOr(c, "id")) != deletedClipIds.end() ||
            getStringOr(c, "trackId") == trackId) {
            continue;
        }
        Ordered copy = c;
        if (!removedMediaTrackIds.empty()) {
            if (auto tbIt = copy.find("trackBinding"); tbIt != copy.end() && tbIt->is_object()) {
                if (removedMediaTrackIds.find(getStringOr(*tbIt, "trackId")) != removedMediaTrackIds.end()) {
                    copy.erase("trackBinding");
                }
            }
            if (auto rfIt = copy.find("reframe"); rfIt != copy.end() && rfIt->is_object()) {
                if (removedMediaTrackIds.find(getStringOr(*rfIt, "trackId")) != removedMediaTrackIds.end()) {
                    rfIt->erase("trackId");
                }
            }
        }
        const std::string pid = getStringOr(copy, "parentId");
        if (!pid.empty() && deletedClipIds.find(pid) != deletedClipIds.end()) {
            copy.erase("parentId");
        }
        nextClips.push_back(std::move(copy));
    }
    cleanupOrphanLinks(nextClips);
    clips = std::move(nextClips);
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opAddTextOnTop(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const Ordered* atVal = findField(op, "atMs");
    if (atVal == nullptr || !isNonNegativeNumber(*atVal)) {
        return makeOpError("invalid_argument", "addTextOnTop requires non-negative atMs");
    }
    std::string text = "Text";
    if (const Ordered* textVal = findField(op, "text")) {
        if (!textVal->is_string()) {
            return makeOpError("invalid_argument", "addTextOnTop.text must be a string");
        }
        text = textVal->get<std::string>();
    }
    double durationMs = kDefaultTextDurationMs;
    if (const Ordered* durVal = findField(op, "durationMs")) {
        if (!isPositiveNumber(*durVal)) {
            return makeOpError("invalid_argument", "addTextOnTop.durationMs must be positive");
        }
        durationMs = durVal->get<double>();
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    Ordered& tracks = ensureArrayField(doc, "tracks");
    std::string targetTrackId;

    for (const auto& t : tracks) {
        const std::string ttype = getStringOr(t, "type");
        if ((ttype == "overlay" || ttype == "video") && !getBoolOr(t, "locked", false)) {
            targetTrackId = getStringOr(t, "id");
            break;
        }
    }

    if (targetTrackId.empty()) {
        targetTrackId = mint.nextId("track");
        if (idExistsInArray(tracks, targetTrackId)) {
            return makeOpError("duplicate_id", "Minted track ID already exists: " + targetTrackId);
        }
        Ordered newTrack = Ordered::object();
        newTrack["id"] = targetTrackId;
        newTrack["name"] = "Text";
        newTrack["type"] = "overlay";
        newTrack["index"] = 0;
        newTrack["visible"] = true;
        newTrack["locked"] = false;
        Ordered nextTracks = Ordered::array();
        nextTracks.push_back(std::move(newTrack));
        for (const auto& t : tracks) {
            nextTracks.push_back(t);
        }
        reindexTracks(nextTracks);
        tracks = std::move(nextTracks);
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const std::string clipId = mint.nextId("clip");
    if (idExistsInArray(clips, clipId)) {
        return makeOpError("duplicate_id", "Minted clip ID already exists: " + clipId);
    }
    Ordered clip = makeCanonicalClip(
        clipId,
        targetTrackId,
        text.empty() ? "Text" : text,
        "text",
        atVal->get<double>(),
        durationMs,
        "generated",
        "draft");
    Ordered textStyle = Ordered::object();
    textStyle["text"] = text;
    textStyle["fontSizePx"] = kDefaultTextFontSizePx;
    textStyle["color"] = "#FFFFFF";
    clip["textStyle"] = std::move(textStyle);
    std::string valErr;
    if (!validateClipRow(clip, valErr)) {
        return makeOpError("invalid_argument", valErr);
    }
    clips.push_back(std::move(clip));
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opReorderTracks(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::vector<std::string> orderedIds;
    if (!hasKey(op, "orderedIds") || !readUniqueStringArray(op.at("orderedIds"), orderedIds, false)) {
        return makeOpError("invalid_argument", "reorderTracks requires non-empty unique orderedIds");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    if (orderedIds.size() != tracks.size()) {
        return makeOpError("invalid_argument", "reorderTracks.orderedIds must match track count");
    }

    Ordered nextTracks = Ordered::array();
    std::unordered_set<std::string> seen;
    for (const auto& rawId : orderedIds) {
        const auto idx = findTrackIndex(tracks, rawId);
        if (!idx.ok()) {
            return makeTrackIndexError(idx, rawId, "Track not found in reorderTracks: " + rawId);
        }
        const std::string cid = getStringOr(tracks[idx.index], "id");
        if (!seen.insert(cid).second) {
            return makeOpError("invalid_argument", "Duplicate track ID in reorderTracks");
        }
        nextTracks.push_back(tracks[idx.index]);
    }
    reindexTracks(nextTracks);
    const bool changed = (nextTracks != tracks);
    if (changed) {
        tracks = std::move(nextTracks);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

// ── 4. Transitions, Fades & Crossfades Handlers ─────────────────────────────

bool isValidTransitionMode(std::string_view mode) {
    return mode == "auto" || mode == "none" || mode == "crossfade" ||
           mode == "dipToColor" || mode == "wipe" || mode == "push" ||
           mode == "slide" || mode == "zoom";
}

OpExecResult opSetClipTransition(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* modeVal = findField(op, "mode");
    const Ordered* patchVal = findField(op, "patch");
    if (rawId.empty() || (modeVal != nullptr) == (patchVal != nullptr)) {
        return makeOpError("invalid_argument", "setClipTransition requires clipId and exactly one of mode or patch");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    if (isClipLocked(doc, clips[idx.index])) {
        return makeOpError("conflict", "Clip is locked");
    }

    Ordered& clip = clips[idx.index];
    const Ordered before = clip;

    if (modeVal != nullptr) {
        if (!modeVal->is_string() || !isValidTransitionMode(modeVal->get<std::string>())) {
            return makeOpError("invalid_argument", "Invalid transition mode");
        }
        const std::string mode = modeVal->get<std::string>();
        if (mode == "none") {
            clip.erase("transitionIn");
        } else {
            double dur = kDefaultTransitionMs;
            if (hasKey(clip, "transitionIn") && clip.at("transitionIn").is_object()) {
                dur = getDoubleOr(clip.at("transitionIn"), "durationMs", kDefaultTransitionMs);
            }
            dur = std::min(dur, clipDurationMs(clip));
            if (const Ordered* caps = findField(op, "sourceCaps"); caps != nullptr && caps->is_object()) {
                const std::string cid = getStringOr(clip, "id");
                if (hasKey(*caps, cid) && isNonNegativeNumber(caps->at(cid))) {
                    dur = std::min(dur, caps->at(cid).get<double>());
                }
            }
            Ordered trans = Ordered::object();
            trans["type"] = (mode == "auto") ? "crossfade" : mode;
            trans["durationMs"] = dur;
            clip["transitionIn"] = std::move(trans);
        }
    } else {
        if (!patchVal->is_object() || patchVal->empty()) {
            return makeOpError("invalid_argument", "setClipTransition.patch must be a non-empty object");
        }
        Ordered trans = (hasKey(clip, "transitionIn") && clip.at("transitionIn").is_object())
                            ? clip.at("transitionIn")
                            : Ordered::object();
        if (!hasKey(trans, "type")) {
            trans["type"] = "crossfade";
        }
        if (!hasKey(trans, "durationMs")) {
            trans["durationMs"] = std::min(kDefaultTransitionMs, clipDurationMs(clip));
        }
        for (const auto& [k, v] : patchVal->items()) {
            if (k == "direction" || k == "color" || k == "map") {
                if (!v.is_string()) {
                    return makeOpError("invalid_argument", "Transition patch field '" + k + "' must be string");
                }
                trans[k] = v;
            } else if (k == "easing") {
                if (v.is_null()) {
                    trans.erase("easing");
                } else if (v.is_string()) {
                    trans["easing"] = v;
                } else {
                    return makeOpError("invalid_argument", "Transition patch 'easing' must be string or null");
                }
            } else if (k == "softness" || k == "scale" || k == "blur" || k == "amount" || k == "seed") {
                if (!isFiniteNumber(v)) {
                    return makeOpError("invalid_argument", "Transition patch field '" + k + "' must be finite number");
                }
                trans[k] = v;
            } else {
                return makeOpError("invalid_argument", "Unknown transition patch field: " + k);
            }
        }
        clip["transitionIn"] = std::move(trans);
    }

    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opSetTransitionDuration(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* durVal = findField(op, "durationMs");
    if (rawId.empty() || durVal == nullptr || !isNonNegativeNumber(*durVal)) {
        return makeOpError("invalid_argument", "setTransitionDuration requires clipId and non-negative durationMs");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    if (isClipLocked(doc, clips[idx.index])) {
        return makeOpError("conflict", "Clip is locked");
    }

    Ordered& clip = clips[idx.index];
    const Ordered before = clip;
    double dur = durVal->get<double>();
    if (const Ordered* caps = findField(op, "sourceCaps"); caps != nullptr && caps->is_object()) {
        const std::string cid = getStringOr(clip, "id");
        if (hasKey(*caps, cid) && isNonNegativeNumber(caps->at(cid))) {
            dur = std::min(dur, caps->at(cid).get<double>());
        }
    }
    dur = std::min(dur, clipDurationMs(clip));

    if (dur <= 0.0) {
        clip.erase("transitionIn");
    } else {
        if (!hasKey(clip, "transitionIn") || !clip["transitionIn"].is_object()) {
            Ordered trans = Ordered::object();
            trans["type"] = "crossfade";
            clip["transitionIn"] = std::move(trans);
        }
        clip["transitionIn"]["durationMs"] = dur;
    }
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opRemoveTransition(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    if (rawId.empty()) {
        return makeOpError("invalid_argument", "removeTransition requires clipId");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    if (isClipLocked(doc, clips[idx.index])) {
        return makeOpError("conflict", "Clip is locked");
    }
    if (!hasKey(clips[idx.index], "transitionIn")) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    clips[idx.index].erase("transitionIn");
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opApplyFades(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::vector<std::string> clipIds;
    if (!hasKey(op, "clipIds") || !readUniqueStringArray(op.at("clipIds"), clipIds, false)) {
        return makeOpError("invalid_argument", "applyFades requires non-empty unique clipIds");
    }
    const Ordered* durVal = findField(op, "durationMs");
    const Ordered* inVal = findField(op, "fadeInMs");
    const Ordered* outVal = findField(op, "fadeOutMs");
    const Ordered* inShapeVal = findField(op, "fadeInShape");
    const Ordered* outShapeVal = findField(op, "fadeOutShape");
    if ((durVal != nullptr && !isNonNegativeNumber(*durVal)) ||
        (inVal != nullptr && !isNonNegativeNumber(*inVal)) ||
        (outVal != nullptr && !isNonNegativeNumber(*outVal))) {
        return makeOpError("invalid_argument", "applyFades durations must be non-negative");
    }
    if ((inShapeVal != nullptr && (!inShapeVal->is_string() || !isValidFadeShape(inShapeVal->get<std::string>()))) ||
        (outShapeVal != nullptr && (!outShapeVal->is_string() || !isValidFadeShape(outShapeVal->get<std::string>())))) {
        return makeOpError("invalid_argument", "Invalid fade shape");
    }

    const double defaultDur = (durVal != nullptr) ? durVal->get<double>() : kDefaultFadeMs;
    Ordered& clips = ensureArrayField(doc, "clips");
    bool changed = false;

    for (const auto& rid : clipIds) {
        const auto idx = findClipIndex(clips, rid);
        if (!idx.ok()) {
            return makeClipIndexError(idx, rid, "Clip not found: " + rid);
        }
        Ordered& clip = clips[idx.index];
        if (isClipLocked(doc, clip)) {
            continue;
        }
        const std::string mt = getStringOr(clip, "mediaType");
        if (!mt.empty() && !canClipFade(mt)) {
            continue;
        }
        const Ordered before = clip;
        const double span = std::max(0.0, clipDurationMs(clip));
        double fi = (inVal != nullptr) ? inVal->get<double>() : ((outVal == nullptr) ? defaultDur : getDoubleOr(clip, "fadeInMs", 0.0));
        double fo = (outVal != nullptr) ? outVal->get<double>() : ((inVal == nullptr) ? defaultDur : getDoubleOr(clip, "fadeOutMs", 0.0));
        fi = std::min(span, std::max(0.0, fi));
        fo = std::min(span, std::max(0.0, fo));
        bool adjustedBoth = false;
        if (fi + fo > span) {
            const double half = span / 2.0;
            fi = std::min(fi, half);
            fo = std::min(fo, half);
            adjustedBoth = true;
        }
        if (inVal != nullptr || outVal == nullptr || adjustedBoth) {
            if (fi > 0.0) {
                clip["fadeInMs"] = fi;
            } else {
                clip.erase("fadeInMs");
            }
        }
        if (outVal != nullptr || inVal == nullptr || adjustedBoth) {
            if (fo > 0.0) {
                clip["fadeOutMs"] = fo;
            } else {
                clip.erase("fadeOutMs");
            }
        }
        if (inShapeVal != nullptr) {
            clip["fadeInShape"] = *inShapeVal;
        }
        if (outShapeVal != nullptr) {
            clip["fadeOutShape"] = *outShapeVal;
        }
        if (clip != before) {
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opClearFades(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::vector<std::string> clipIds;
    if (!hasKey(op, "clipIds") || !readUniqueStringArray(op.at("clipIds"), clipIds, false)) {
        return makeOpError("invalid_argument", "clearFades requires non-empty unique clipIds");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    bool changed = false;
    for (const auto& rid : clipIds) {
        const auto idx = findClipIndex(clips, rid);
        if (!idx.ok()) {
            return makeClipIndexError(idx, rid, "Clip not found: " + rid);
        }
        Ordered& clip = clips[idx.index];
        if (isClipLocked(doc, clip)) {
            continue;
        }
        const Ordered before = clip;
        clip.erase("fadeInMs");
        clip.erase("fadeOutMs");
        clip.erase("fadeInShape");
        clip.erase("fadeOutShape");
        if (clip != before) {
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opApplyAudioCrossfades(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::vector<std::string> clipIds;
    if (!hasKey(op, "clipIds") || !readUniqueStringArray(op.at("clipIds"), clipIds, false)) {
        return makeOpError("invalid_argument", "applyAudioCrossfades requires non-empty unique clipIds");
    }
    double durationMs = kDefaultFadeMs;
    if (const Ordered* durVal = findField(op, "durationMs")) {
        if (!isNonNegativeNumber(*durVal)) {
            return makeOpError("invalid_argument", "applyAudioCrossfades.durationMs must be non-negative");
        }
        durationMs = durVal->get<double>();
    }
    if (durationMs <= 0.0) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    std::unordered_set<std::string> chosen;
    for (const auto& rid : clipIds) {
        const auto idx = findClipIndex(clips, rid);
        if (!idx.ok()) {
            return makeClipIndexError(idx, rid, "Clip not found: " + rid);
        }
        if (getStringOr(clips[idx.index], "mediaType") == "audio" && !isClipLocked(doc, clips[idx.index])) {
            chosen.insert(getStringOr(clips[idx.index], "id"));
        }
    }
    if (chosen.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    Ordered working = clips;
    const double bpm = docBpm(doc);
    std::vector<std::pair<std::size_t, std::size_t>> cuts;
    std::unordered_set<std::string> seenCuts;

    for (std::size_t i = 0; i < clips.size(); ++i) {
        const std::string cid = getStringOr(clips[i], "id");
        if (chosen.find(cid) == chosen.end()) {
            continue;
        }
        std::optional<std::size_t> beforeIdx;
        std::optional<std::size_t> afterIdx;
        for (std::size_t j = 0; j < clips.size(); ++j) {
            if (i == j || getStringOr(clips[j], "mediaType") != "audio" ||
                getStringOr(clips[j], "trackId") != getStringOr(clips[i], "trackId")) {
                continue;
            }
            if (std::abs(clipEndMs(clips[j]) - clipStartMs(clips[i])) <= kTouchMs) {
                beforeIdx = j;
            }
            if (std::abs(clipEndMs(clips[i]) - clipStartMs(clips[j])) <= kTouchMs) {
                afterIdx = j;
            }
        }
        if (beforeIdx.has_value()) {
            const std::string key = getStringOr(clips[*beforeIdx], "id") + ">" + cid;
            if (seenCuts.insert(key).second) {
                cuts.emplace_back(*beforeIdx, i);
            }
        } else {
            const double span = std::floor(std::min(durationMs, clipDurationMs(working[i]) / 2.0));
            if (span > 0.0) {
                working[i]["fadeInMs"] = span;
                working[i]["fadeInShape"] = "plus3dB";
            }
        }
        if (afterIdx.has_value()) {
            const std::string key = cid + ">" + getStringOr(clips[*afterIdx], "id");
            if (seenCuts.insert(key).second) {
                cuts.emplace_back(i, *afterIdx);
            }
        } else {
            const double span = std::floor(std::min(durationMs, clipDurationMs(working[i]) / 2.0));
            if (span > 0.0) {
                working[i]["fadeOutMs"] = span;
                working[i]["fadeOutShape"] = "plus3dB";
            }
        }
    }

    for (const auto& [outIdx, inIdx] : cuts) {
        if (isClipLocked(doc, working[outIdx]) || isClipLocked(doc, working[inIdx])) {
            continue;
        }
        const double overlapMs = std::floor(std::min(durationMs, clipDurationMs(working[inIdx]) / 2.0));
        if (overlapMs > 0.0) {
            std::string err;
            auto extended = trimSingleClip(working[outIdx], "end", overlapMs, std::nullopt, bpm, err);
            if (extended.has_value()) {
                working[outIdx] = std::move(*extended);
                working[outIdx]["fadeOutMs"] = overlapMs;
                working[outIdx]["fadeOutShape"] = "plus3dB";
                working[inIdx]["fadeInMs"] = overlapMs;
                working[inIdx]["fadeInShape"] = "plus3dB";
                continue;
            }
        }
        const double halfMs = std::floor(std::min(
            durationMs / 2.0,
            std::min(clipDurationMs(working[outIdx]) / 2.0, clipDurationMs(working[inIdx]) / 2.0)));
        if (halfMs > 0.0) {
            working[outIdx]["fadeOutMs"] = halfMs;
            working[outIdx]["fadeOutShape"] = "plus3dB";
            working[inIdx]["fadeInMs"] = halfMs;
            working[inIdx]["fadeInShape"] = "plus3dB";
        }
    }

    const bool changed = (working != clips);
    if (changed) {
        clips = std::move(working);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

// ── 5. Frame Hold Handlers ──────────────────────────────────────────────────

double evalTimeRemapMs(const Ordered& tr, double t) {
    const Ordered* kfs = findField(tr, "keyframes");
    if (kfs == nullptr || !kfs->is_array() || kfs->empty()) {
        return 0.0;
    }
    std::vector<Ordered> sorted;
    sorted.reserve(kfs->size());
    for (const auto& k : *kfs) {
        if (k.is_object() && hasKey(k, "t") && hasKey(k, "sourceMs")) {
            Ordered entry = Ordered::object();
            entry["t"] = getDoubleOr(k, "t", 0.0);
            entry["value"] = getDoubleOr(k, "sourceMs", 0.0);
            if (const Ordered* e = findField(k, "easing"); e != nullptr && e->is_string()) {
                entry["easing"] = *e;
            }
            sorted.push_back(std::move(entry));
        }
    }
    std::stable_sort(sorted.begin(), sorted.end(), [](const Ordered& a, const Ordered& b) {
        return getDoubleOr(a, "t", 0.0) < getDoubleOr(b, "t", 0.0);
    });
    return std::max(0.0, curveValueAtT(sorted, t));
}

double sourceMsAt(const Ordered& clip, double requestedMs) {
    double timelineMs = requestedMs;
    const double start = clipStartMs(clip);
    if (const Ordered* st = findField(clip, "steppedTime"); st != nullptr && st->is_object()) {
        const double sfps = getDoubleOr(*st, "fps", 0.0);
        if (std::isfinite(sfps) && sfps > 0.0) {
            const double step = 1000.0 / sfps;
            timelineMs = start + std::floor((requestedMs - start) / step) * step;
        }
    }
    if (const Ordered* tr = findField(clip, "timeRemap"); tr != nullptr && tr->is_object()) {
        const double dur = clipDurationMs(clip);
        const double t = dur > 0.0 ? (timelineMs - start) / dur : 0.0;
        const Ordered* kfs = findField(*tr, "keyframes");
        if (kfs != nullptr && kfs->is_array() && !kfs->empty()) {
            return evalTimeRemapMs(*tr, t);
        }
    }
    return std::max(0.0, getDoubleOr(clip, "inPointMs", 0.0) + (timelineMs - start) * sourceRate(clip));
}

Ordered makeHoldTimeRemap(double sourceMs, std::string_view holdOn) {
    Ordered tr = Ordered::object();
    tr["enabled"] = true;
    tr["hold"] = true;
    tr["holdOn"] = std::string(holdOn);
    tr["sourceTimeMs"] = sourceMs;
    Ordered kfs = Ordered::array();
    Ordered k0 = Ordered::object();
    k0["t"] = 0.0;
    k0["sourceMs"] = sourceMs;
    Ordered k1 = Ordered::object();
    k1["t"] = 1.0;
    k1["sourceMs"] = sourceMs;
    kfs.push_back(std::move(k0));
    kfs.push_back(std::move(k1));
    tr["keyframes"] = std::move(kfs);
    return tr;
}

bool splitLinkAwareForHold(
    const Ordered& doc,
    Ordered& clipsInOut,
    const std::unordered_set<std::string>& requestedIds,
    double atMs,
    MintContext& mint,
    std::unordered_map<std::string, std::string>& rightIdsOut,
    std::string& errCodeOut,
    std::string& errMsgOut) {
    rightIdsOut.clear();
    const double bpm = docBpm(doc);
    std::vector<std::string> rootVec(requestedIds.begin(), requestedIds.end());
    const auto targets = expandMoveUnitIds(clipsInOut, rootVec, true);

    for (const auto& c : clipsInOut) {
        const std::string cid = getStringOr(c, "id");
        if (targets.find(cid) == targets.end()) {
            continue;
        }
        const double cs = clipStartMs(c);
        const double ce = clipEndMs(c);
        if (cs < atMs && atMs < ce) {
            if (isClipLocked(doc, c)) {
                errCodeOut = "conflict";
                errMsgOut = "Unlock the clip and its linked clips before adding a frame hold.";
                return false;
            }
            if (hasNonConstantTimeRemap(c) || isGroupClip(c)) {
                errCodeOut = "invalid_argument";
                errMsgOut = "This clip and its linked clips could not be split here.";
                return false;
            }
        }
    }

    std::unordered_map<std::string, std::pair<std::string, std::string>> splitLinkPairs;
    Ordered nextClips = Ordered::array();
    for (const auto& c : clipsInOut) {
        const std::string cid = getStringOr(c, "id");
        const double cs = clipStartMs(c);
        const double ce = clipEndMs(c);
        if (targets.find(cid) != targets.end() && cs < atMs && atMs < ce) {
            std::string rightId = mint.nextId(cid + ".right");
            if (idExistsInArray(clipsInOut, rightId) || idExistsInArray(nextClips, rightId)) {
                errCodeOut = "duplicate_id";
                errMsgOut = "Minted clip ID already exists: " + rightId;
                return false;
            }
            rightIdsOut.emplace(cid, rightId);
            auto [left, right] = splitSingleClip(c, atMs, bpm, "shorten", std::move(rightId), mint);
            const std::string lid = getStringOr(c, "linkId");
            if (!lid.empty()) {
                auto it = splitLinkPairs.find(lid);
                if (it == splitLinkPairs.end()) {
                    std::string leftLink = mint.nextId("link." + lid + ".left");
                    std::string rightLink = mint.nextId("link." + lid + ".right");
                    it = splitLinkPairs.emplace(lid, std::make_pair(std::move(leftLink), std::move(rightLink))).first;
                }
                left["linkId"] = it->second.first;
                right["linkId"] = it->second.second;
            }
            nextClips.push_back(std::move(left));
            nextClips.push_back(std::move(right));
        } else {
            nextClips.push_back(c);
        }
    }
    clipsInOut = std::move(nextClips);
    return true;
}

OpExecResult opFrameHoldAdd(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    std::vector<std::string> clipIds;
    const Ordered* atVal = findField(op, "atMs");
    if (!hasKey(op, "clipIds") || !readUniqueStringArray(op.at("clipIds"), clipIds, false) ||
        atVal == nullptr || !isNonNegativeNumber(*atVal)) {
        return makeOpError("invalid_argument", "frameHold.add requires non-empty unique clipIds and non-negative atMs");
    }
    const double atMs = atVal->get<double>();
    Ordered& clips = ensureArrayField(doc, "clips");

    std::unordered_map<std::string, double> heldSourcesByOrigId;
    std::unordered_set<std::string> selectedToSplit;
    for (const auto& rid : clipIds) {
        const auto idx = findClipIndex(clips, rid);
        if (!idx.ok()) {
            return makeClipIndexError(idx, rid, "Clip not found: " + rid);
        }
        const Ordered& c = clips[idx.index];
        if (getStringOr(c, "mediaType") != "video" || !(clipStartMs(c) <= atMs && atMs < clipEndMs(c))) {
            continue;
        }
        if (isClipLocked(doc, c)) {
            return makeOpError("conflict", "Unlock the clip and its track before adding a frame hold.");
        }
        if (hasNonConstantTimeRemap(c)) {
            return makeOpError("invalid_argument", "Clear the time remap on this clip first.");
        }
        const std::string cid = getStringOr(c, "id");
        heldSourcesByOrigId.emplace(cid, sourceMsAt(c, atMs));
        if (clipStartMs(c) < atMs) {
            selectedToSplit.insert(cid);
        }
    }
    if (heldSourcesByOrigId.empty()) {
        return makeOpError("invalid_argument", "Place the playhead over a video clip.");
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    Ordered working = clips;
    std::unordered_map<std::string, std::string> rightIds;
    if (!selectedToSplit.empty()) {
        std::string errCode;
        std::string errMsg;
        if (!splitLinkAwareForHold(doc, working, selectedToSplit, atMs, mint, rightIds, errCode, errMsg)) {
            return makeOpError(std::move(errCode), std::move(errMsg));
        }
    }

    std::unordered_map<std::string, double> targetSources;
    for (const auto& [origId, srcMs] : heldSourcesByOrigId) {
        const auto it = rightIds.find(origId);
        const std::string targetId = (it != rightIds.end()) ? it->second : origId;
        targetSources.emplace(targetId, srcMs);
    }

    for (auto& c : working) {
        const auto it = targetSources.find(getStringOr(c, "id"));
        if (it == targetSources.end()) {
            continue;
        }
        const double rate = sourceRate(c);
        const double inMs = getDoubleOr(c, "inPointMs", 0.0);
        const double outMs = hasKey(c, "outPointMs") ? getDoubleOr(c, "outPointMs", 0.0) : inMs + clipDurationMs(c) * rate;
        c["inPointMs"] = inMs;
        c["outPointMs"] = outMs;
        c["timeRemap"] = makeHoldTimeRemap(it->second, "playhead");
    }

    const bool changed = (working != clips);
    if (changed) {
        clips = std::move(working);
    }
    return OpExecResult{true, changed, {}, {}, std::move(mint.idMap)};
}

OpExecResult opFrameHoldInsertSegment(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* atVal = findField(op, "atMs");
    const Ordered* durVal = findField(op, "durationMs");
    if (rawId.empty() || atVal == nullptr || !isNonNegativeNumber(*atVal) ||
        durVal == nullptr || !isPositiveNumber(*durVal)) {
        return makeOpError("invalid_argument", "frameHold.insertSegment requires clipId, non-negative atMs, positive durationMs");
    }
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    const Ordered target = clips[idx.index];
    const double atMs = atVal->get<double>();
    const double cs = clipStartMs(target);
    const double ce = clipEndMs(target);
    if (getStringOr(target, "mediaType") != "video" || !(cs <= atMs && atMs < ce)) {
        return makeOpError("invalid_argument", "Place the playhead over a video clip.");
    }
    if (isClipLocked(doc, target) || isGroupClip(target)) {
        return makeOpError("conflict", "Unlock the clip and its track before adding a frame hold.");
    }
    if (hasNonConstantTimeRemap(target)) {
        return makeOpError("invalid_argument", "Clear the time remap on this clip first.");
    }

    const double fps = docFps(doc);
    const double holdDur = std::max(durVal->get<double>(), 1000.0 / fps);
    const double rate = sourceRate(target);
    const double origIn = getDoubleOr(target, "inPointMs", 0.0);
    const double origOut = hasKey(target, "outPointMs") ? getDoubleOr(target, "outPointMs", 0.0) : origIn + clipDurationMs(target) * rate;
    const double holdSrcMs = sourceMsAt(target, atMs);
    const std::string targetId = getStringOr(target, "id");
    const std::string targetTrackId = getStringOr(target, "trackId");
    const std::string targetLinkId = getStringOr(target, "linkId");

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    Ordered working = clips;
    std::unordered_map<std::string, std::string> rightIds;
    std::string splitErrCode;
    std::string splitErrMsg;
    if (!splitLinkAwareForHold(doc, working, {targetId}, atMs, mint, rightIds, splitErrCode, splitErrMsg)) {
        return makeOpError(std::move(splitErrCode), std::move(splitErrMsg));
    }

    // Matching FrameHold.cpp: at video's first frame, split any linked audio that started earlier.
    if (atMs == cs && !targetLinkId.empty()) {
        const double bpm = docBpm(doc);
        Ordered cut = Ordered::array();
        for (const auto& c : working) {
            if (getStringOr(c, "id") != targetId &&
                getStringOr(c, "linkId") == targetLinkId &&
                clipStartMs(c) < atMs && atMs < clipEndMs(c)) {
                if (isClipLocked(doc, c)) {
                    return makeOpError("conflict", "A linked clip is locked.");
                }
                std::string rightId = mint.nextId(getStringOr(c, "id") + ".right");
                auto [head, tail] = splitSingleClip(c, atMs, bpm, "shorten", std::move(rightId), mint);
                head.erase("linkId");
                cut.push_back(std::move(head));
                cut.push_back(std::move(tail));
            } else {
                cut.push_back(c);
            }
        }
        working = std::move(cut);
    }

    const std::string holdId = mint.nextId("holdClip");
    if (idExistsInArray(clips, holdId) || idExistsInArray(working, holdId)) {
        return makeOpError("duplicate_id", "Minted hold clip ID already exists: " + holdId);
    }
    Ordered holdClip = target;
    holdClip["id"] = holdId;
    holdClip["startMs"] = atMs;
    holdClip["durationMs"] = holdDur;
    const bool inside = holdSrcMs < origOut;
    holdClip["inPointMs"] = inside ? holdSrcMs : origIn;
    holdClip["outPointMs"] = inside ? std::min(holdSrcMs + holdDur * rate, origOut) : origOut;
    holdClip["timeRemap"] = makeHoldTimeRemap(holdSrcMs, "playhead");
    // Clear inherited timed content & link state (matching FrameHold.cpp).
    for (const char* key : {"linkId", "caption", "animations", "paramCurves",
                            "transitionIn", "transitionOut", "transitions",
                            "fadeInMs", "fadeOutMs", "fadeInShape", "fadeOutShape", "markers"}) {
        holdClip.erase(key);
    }

    const auto lockedTracks = lockedTrackIdSet(doc);
    Ordered nextClips = Ordered::array();
    bool inserted = false;
    for (auto& other : working) {
        const std::string tid = getStringOr(other, "trackId");
        const bool locked = getBoolOr(other, "locked", false) || lockedTracks.find(tid) != lockedTracks.end();
        const bool synced = (tid == targetTrackId) || (syncLockOff.find(tid) == syncLockOff.end());
        if (!locked && synced && clipStartMs(other) >= atMs - kTouchMs) {
            other["startMs"] = clipStartMs(other) + holdDur;
        }
        if (!inserted && tid == targetTrackId && clipStartMs(other) >= atMs) {
            nextClips.push_back(std::move(holdClip));
            inserted = true;
        }
        nextClips.push_back(std::move(other));
    }
    if (!inserted) {
        nextClips.push_back(std::move(holdClip));
    }

    clips = std::move(nextClips);
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opFrameHoldOptions(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::vector<std::string> clipIds;
    if (!hasKey(op, "clipIds") || !readUniqueStringArray(op.at("clipIds"), clipIds, false)) {
        return makeOpError("invalid_argument", "frameHold.options requires non-empty unique clipIds");
    }
    const bool enabled = getBoolOr(op, "enabled", true);
    const std::string holdOn = getStringOr(op, "holdOn", "in");
    if (holdOn != "in" && holdOn != "out" && holdOn != "playhead" &&
        holdOn != "sequenceTime" && holdOn != "sourceTime") {
        return makeOpError("invalid_argument", "Invalid frameHold.options.holdOn");
    }
    const Ordered* playheadVal = findField(op, "playheadMs");
    const Ordered* timeVal = findField(op, "timeMs");
    if (enabled) {
        if (holdOn == "playhead" && (playheadVal == nullptr || !isFiniteNumber(*playheadVal))) {
            return makeOpError("invalid_argument", "frameHold.options holdOn='playhead' requires playheadMs");
        }
        if ((holdOn == "sequenceTime" || holdOn == "sourceTime") && (timeVal == nullptr || !isFiniteNumber(*timeVal))) {
            return makeOpError("invalid_argument", "frameHold.options requires timeMs for sequenceTime/sourceTime");
        }
    }

    const double fps = docFps(doc);
    const double frameMs = 1000.0 / fps;
    Ordered& clips = ensureArrayField(doc, "clips");
    bool changed = false;
    for (const auto& rid : clipIds) {
        const auto idx = findClipIndex(clips, rid);
        if (!idx.ok()) {
            return makeClipIndexError(idx, rid, "Clip not found: " + rid);
        }
        Ordered& c = clips[idx.index];
        if (getStringOr(c, "mediaType") != "video") {
            continue;
        }
        if (isClipLocked(doc, c)) {
            return makeOpError("conflict", "Unlock the clip and its track before updating frame hold.");
        }
        if (!enabled) {
            // Only remove timeRemap when it is actually a hold remap (CPP-114).
            if (!isHoldRemap(c)) {
                continue;
            }
            c.erase("timeRemap");
            const double inMs = getDoubleOr(c, "inPointMs", 0.0);
            const double rate = sourceRate(c);
            const double outMs = hasKey(c, "outPointMs") ? getDoubleOr(c, "outPointMs", inMs) : inMs + clipDurationMs(c) * rate;
            const double window = (outMs - inMs) / rate;
            if (window > 0.0 && clipDurationMs(c) > window) {
                c["durationMs"] = window;
                if (hasKey(c, "animations") && c["animations"].is_array()) {
                    Ordered nextAnims = Ordered::array();
                    for (const auto& anim : c["animations"]) {
                        if (isSourceAnchoredAnimationObj(anim)) {
                            nextAnims.push_back(sliceSourceAnimationObj(anim, inMs, inMs + window * rate, window));
                        } else {
                            nextAnims.push_back(anim);
                        }
                    }
                    c["animations"] = std::move(nextAnims);
                }
            }
            changed = true;
            continue;
        }
        Ordered moving = c;
        if (isHoldRemap(moving)) {
            moving.erase("timeRemap");
        }
        const double start = clipStartMs(moving);
        const double end = clipEndMs(moving);
        const double inMs = getDoubleOr(moving, "inPointMs", 0.0);
        const double rate = sourceRate(moving);
        const double outMs = hasKey(moving, "outPointMs") ? getDoubleOr(moving, "outPointMs", inMs) : inMs + clipDurationMs(moving) * rate;
        const double lastSource = std::max(inMs, outMs - frameMs * rate);
        const bool hasNonHoldRemap = hasNonConstantTimeRemap(moving);
        const auto mappedAt = [&](double time) -> double {
            const double clamped = std::clamp(time, start, std::max(start, std::nextafter(end, start)));
            const double mapped = sourceMsAt(moving, clamped);
            return hasNonHoldRemap ? mapped : std::min(mapped, lastSource);
        };
        double srcMs = mappedAt(start);
        if (holdOn == "out") {
            srcMs = mappedAt(std::max(start, end - frameMs));
        } else if (holdOn == "playhead") {
            srcMs = mappedAt(playheadVal->get<double>());
        } else if (holdOn == "sequenceTime") {
            srcMs = mappedAt(timeVal->get<double>());
        } else if (holdOn == "sourceTime") {
            srcMs = std::max(0.0, timeVal->get<double>());
        }
        c["inPointMs"] = inMs;
        c["outPointMs"] = outMs;
        Ordered tr = makeHoldTimeRemap(srcMs, holdOn);
        if (!hasKey(c, "timeRemap") || c.at("timeRemap") != tr) {
            c["timeRemap"] = std::move(tr);
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

// ── 6. Marker Handlers (Disjoint "markers" Domain) ──────────────────────────

OpExecResult opMarkersAdd(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const Ordered* timeVal = findField(op, "timeMs");
    if (timeVal == nullptr || !isNonNegativeNumber(*timeVal)) {
        return makeOpError("invalid_argument", "markers.add requires non-negative timeMs");
    }

    Ordered& markers = ensureArrayField(doc, "markers");
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::string id;
    if (const Ordered* idVal = findField(op, "id")) {
        if (!isNonEmptyString(*idVal)) {
            return makeOpError("invalid_argument", "markers.add.id must be a non-empty string");
        }
        id = idVal->get<std::string>();
        mint.idMap["marker"] = id;
    } else {
        id = mint.nextId("marker");
    }
    if (idExistsInArray(markers, id)) {
        return makeOpError("duplicate_id", "Marker ID already exists: " + id);
    }

    std::string label;
    if (const Ordered* labelVal = findField(op, "label")) {
        if (!labelVal->is_string()) {
            return makeOpError("invalid_argument", "markers.add.label must be a string");
        }
        label = labelVal->get<std::string>();
    }

    Ordered marker = Ordered::object();
    marker["id"] = id;
    marker["timeMs"] = wholeMs(timeVal->get<double>());
    marker["label"] = label;

    for (const char* key : {"color", "note", "author"}) {
        if (const Ordered* v = findField(op, key)) {
            if (!v->is_string()) {
                return makeOpError("invalid_argument", std::string("markers.add.") + key + " must be a string");
            }
            const std::string text = v->get<std::string>();
            if (!text.empty()) {
                marker[key] = text;
            }
        }
    }
    if (const Ordered* durVal = findField(op, "durationMs")) {
        if (!isNonNegativeNumber(*durVal)) {
            return makeOpError("invalid_argument", "markers.add.durationMs must be non-negative");
        }
        const double d = wholeMs(durVal->get<double>());
        if (d > 0.0) {
            marker["durationMs"] = d;
        }
    }

    markers.push_back(std::move(marker));
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opMarkersUpdate(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::vector<std::string> rawIds;
    const Ordered* patchVal = findField(op, "patch");
    if (!hasKey(op, "ids") || !readUniqueStringArray(op.at("ids"), rawIds, false) ||
        patchVal == nullptr || !patchVal->is_object() || patchVal->empty()) {
        return makeOpError("invalid_argument", "markers.update requires non-empty unique ids and non-empty patch");
    }

    const bool hasTimeOrDur = hasKey(*patchVal, "timeMs") || hasKey(*patchVal, "durationMs");
    if (hasTimeOrDur && rawIds.size() != 1U) {
        return makeOpError("invalid_argument", "markers.update timeMs/durationMs changes require exactly one marker ID");
    }

    for (const auto& [k, v] : patchVal->items()) {
        if (k == "timeMs" || k == "durationMs") {
            if (!isNonNegativeNumber(v)) {
                return makeOpError("invalid_argument", "markers.update patch." + k + " must be non-negative");
            }
        } else if (k == "label" || k == "color" || k == "note" || k == "author") {
            if (!v.is_string()) {
                return makeOpError("invalid_argument", "markers.update patch." + k + " must be string");
            }
        } else {
            return makeOpError("invalid_argument", "Unknown marker patch field: " + k);
        }
    }

    Ordered& markers = ensureArrayField(doc, "markers");
    const std::vector<std::string> allIds = collectRowIds(markers);
    std::unordered_set<std::string> targetIds;
    for (const auto& rid : rawIds) {
        const auto resolved = resolveIdInListStatus(rid, allIds);
        if (resolved.status == IdResolveStatus::Ambiguous) {
            return makeOpError("ambiguous_id", "Ambiguous marker ID prefix: " + rid);
        }
        if (resolved.status != IdResolveStatus::Ok) {
            return makeOpError("not_found", "Marker not found: " + rid);
        }
        targetIds.insert(resolved.id);
    }

    bool changed = false;
    for (auto& m : markers) {
        if (targetIds.find(getStringOr(m, "id")) == targetIds.end()) {
            continue;
        }
        const Ordered before = m;
        if (const Ordered* v = findField(*patchVal, "label")) {
            m["label"] = *v;
        }
        for (const char* key : {"color", "note", "author"}) {
            if (const Ordered* v = findField(*patchVal, key)) {
                const std::string text = v->get<std::string>();
                if (text.empty()) {
                    m.erase(key);
                } else {
                    m[key] = text;
                }
            }
        }
        if (const Ordered* v = findField(*patchVal, "timeMs")) {
            m["timeMs"] = wholeMs(v->get<double>());
        }
        if (const Ordered* v = findField(*patchVal, "durationMs")) {
            const double d = wholeMs(v->get<double>());
            if (d > 0.0) {
                m["durationMs"] = d;
            } else {
                m.erase("durationMs");
            }
        }
        if (m != before) {
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opMarkersRemove(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* idVal = findField(op, "id");
    const Ordered* idsVal = findField(op, "ids");
    if ((idVal != nullptr) == (idsVal != nullptr)) {
        return makeOpError("invalid_argument", "markers.remove requires exactly one of id or ids");
    }

    std::vector<std::string> rawIds;
    if (idVal != nullptr) {
        if (!isNonEmptyString(*idVal)) {
            return makeOpError("invalid_argument", "markers.remove.id must be non-empty string");
        }
        rawIds.push_back(idVal->get<std::string>());
    } else if (!readUniqueStringArray(*idsVal, rawIds, false)) {
        return makeOpError("invalid_argument", "markers.remove.ids must be non-empty unique strings");
    }

    Ordered& markers = ensureArrayField(doc, "markers");
    const std::vector<std::string> allIds = collectRowIds(markers);
    std::unordered_set<std::string> removeIds;
    for (const auto& rid : rawIds) {
        const auto resolved = resolveIdInListStatus(rid, allIds);
        if (resolved.status == IdResolveStatus::Ambiguous) {
            return makeOpError("ambiguous_id", "Ambiguous marker ID prefix: " + rid);
        }
        if (resolved.status == IdResolveStatus::Ok) {
            removeIds.insert(resolved.id);
        }
    }

    Ordered next = Ordered::array();
    for (const auto& m : markers) {
        if (removeIds.find(getStringOr(m, "id")) == removeIds.end()) {
            next.push_back(m);
        }
    }
    const bool changed = (next.size() != markers.size());
    if (changed) {
        markers = std::move(next);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

// ── 7. Track Automation Handlers ────────────────────────────────────────────

OpExecResult opSetTrackAutomationMode(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "trackId");
    const std::string mode = getStringOr(op, "mode");
    if (rawId.empty() ||
        (mode != "off" && mode != "read" && mode != "touch" && mode != "latch" && mode != "write")) {
        return makeOpError("invalid_argument", "setTrackAutomationMode requires trackId and valid mode");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }
    if (getStringOr(tracks[idx.index], "automationMode") == mode) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    tracks[idx.index]["automationMode"] = mode;
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opWriteTrackAutomationPass(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "trackId");
    const std::string param = getStringOr(op, "param");
    const Ordered* passVal = findField(op, "pass");
    if (rawId.empty() || param.empty() || passVal == nullptr || !passVal->is_object()) {
        return makeOpError("invalid_argument", "writeTrackAutomationPass requires trackId, param, and pass");
    }

    const Ordered* targetVal = findField(op, "target");
    Ordered resolvedTarget = Ordered::object();
    if (targetVal != nullptr) {
        if (!targetVal->is_object()) {
            return makeOpError("invalid_argument", "writeTrackAutomationPass.target must be an object");
        }
        const std::string kind = getStringOr(*targetVal, "kind");
        const std::string tparam = getStringOr(*targetVal, "param");
        if (kind == "device") {
            const std::string deviceId = getStringOr(*targetVal, "deviceId");
            if (deviceId.empty() || tparam.empty()) {
                return makeOpError("invalid_argument", "Device automation target requires deviceId and param");
            }
            const std::string qualified = deviceId + std::string(1, '\x1f') + tparam;
            if (param != tparam && param != qualified) {
                return makeOpError("invalid_argument", "Device target param must match op param");
            }
            resolvedTarget = *targetVal;
        } else if (kind == "mixer") {
            if ((param != "pan" && param != "volumeDb") || tparam != param) {
                return makeOpError("invalid_argument", "Mixer target requires matching pan or volumeDb param");
            }
            resolvedTarget = *targetVal;
        } else {
            return makeOpError("invalid_argument", "Automation target kind must be 'mixer' or 'device'");
        }
    } else {
        if (param != "pan" && param != "volumeDb") {
            return makeOpError("invalid_argument", "Default mixer automation requires param 'pan' or 'volumeDb'");
        }
        resolvedTarget["kind"] = "mixer";
        resolvedTarget["param"] = param;
    }

    const Ordered* startVal = findField(*passVal, "startMs");
    const Ordered* endVal = findField(*passVal, "endMs");
    const Ordered* samplesVal = findField(*passVal, "samples");
    if (startVal == nullptr || endVal == nullptr || samplesVal == nullptr ||
        !isNonNegativeNumber(*startVal) || !isNonNegativeNumber(*endVal) ||
        !samplesVal->is_array() || samplesVal->empty()) {
        return makeOpError("invalid_argument", "Automation pass requires startMs, endMs, and non-empty samples");
    }

    double prevTime = -1.0;
    for (const auto& s : *samplesVal) {
        if (!s.is_object() || !hasKey(s, "timeMs") || !hasKey(s, "value") ||
            !isNonNegativeNumber(s.at("timeMs")) || !isFiniteNumber(s.at("value"))) {
            return makeOpError("invalid_argument", "Invalid automation pass sample");
        }
        const double t = s.at("timeMs").get<double>();
        if (t <= prevTime) {
            return makeOpError("invalid_argument", "Automation pass samples must have strictly increasing timeMs");
        }
        prevTime = t;
    }
    const double passStart = startVal->get<double>();
    const double passEnd = endVal->get<double>();
    if ((*samplesVal)[0].at("timeMs").get<double>() != passStart || prevTime != passEnd) {
        return makeOpError("invalid_argument", "Automation pass samples must span [startMs, endMs]");
    }

    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }

    Ordered& track = tracks[idx.index];
    Ordered& lanes = ensureArrayField(track, "automation");

    std::optional<std::size_t> laneIdx;
    for (std::size_t i = 0; i < lanes.size(); ++i) {
        if (!lanes[i].is_object()) {
            continue;
        }
        const bool sameTarget = hasKey(lanes[i], "target") && savejson::jsonSemanticEqual(lanes[i].at("target"), resolvedTarget);
        const bool sameParam = !hasKey(lanes[i], "target") && getStringOr(lanes[i], "param") == param;
        if (sameTarget || sameParam) {
            laneIdx = i;
            break;
        }
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    Ordered lane = laneIdx.has_value() ? lanes[*laneIdx] : Ordered::object();
    if (!laneIdx.has_value()) {
        const std::string laneId = mint.nextId("lane");
        if (idExistsInArray(lanes, laneId)) {
            return makeOpError("duplicate_id", "Minted automation lane ID already exists: " + laneId);
        }
        lane["id"] = laneId;
        lane["param"] = param;
        lane["target"] = resolvedTarget;
        lane["points"] = Ordered::array();
    } else if (getStringOr(lane, "id").empty()) {
        const std::string laneId = mint.nextId("lane");
        if (idExistsInArray(lanes, laneId)) {
            return makeOpError("duplicate_id", "Minted automation lane ID already exists: " + laneId);
        }
        lane["id"] = laneId;
    }

    std::vector<Ordered> mergedPoints;
    if (hasKey(lane, "points") && lane["points"].is_array()) {
        for (const auto& pt : lane["points"]) {
            const double t = getDoubleOr(pt, "timeMs", 0.0);
            if (t < passStart || t > passEnd) {
                mergedPoints.push_back(pt);
            }
        }
    }
    for (const auto& s : *samplesVal) {
        Ordered pt = Ordered::object();
        pt["timeMs"] = s.at("timeMs");
        pt["value"] = s.at("value");
        mergedPoints.push_back(std::move(pt));
    }
    std::stable_sort(mergedPoints.begin(), mergedPoints.end(), [](const Ordered& a, const Ordered& b) {
        return getDoubleOr(a, "timeMs", 0.0) < getDoubleOr(b, "timeMs", 0.0);
    });

    Ordered nextPoints = Ordered::array();
    for (auto& pt : mergedPoints) {
        nextPoints.push_back(std::move(pt));
    }
    lane["points"] = std::move(nextPoints);

    if (laneIdx.has_value()) {
        if (lanes[*laneIdx] == lane) {
            return OpExecResult{true, false, {}, {}, Ordered::object()};
        }
        lanes[*laneIdx] = std::move(lane);
    } else {
        lanes.push_back(std::move(lane));
    }
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opSetTrackAutomation(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "trackId");
    const Ordered* lanesVal = findField(op, "automation");
    if (rawId.empty() || lanesVal == nullptr || !lanesVal->is_array()) {
        return makeOpError("invalid_argument", "setTrackAutomation requires trackId and automation array");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }
    if (hasKey(tracks[idx.index], "automation") && tracks[idx.index].at("automation") == *lanesVal) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    tracks[idx.index]["automation"] = *lanesVal;
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

// ── 8. Keyframe Handlers (13) — Canonical custom.curves & paramCurves ───────

void sortCanonicalKeyframes(Ordered& kfs) {
    if (!kfs.is_array()) {
        return;
    }
    std::vector<Ordered> vec(kfs.begin(), kfs.end());
    std::stable_sort(vec.begin(), vec.end(), [](const Ordered& a, const Ordered& b) {
        return getDoubleOr(a, "t", 0.0) < getDoubleOr(b, "t", 0.0);
    });
    kfs = Ordered::array();
    for (auto& k : vec) {
        kfs.push_back(std::move(k));
    }
}

bool isEditableNumericClipField(std::string_view field) noexcept {
    return field == "opacity" || field == "volumeDb" || field == "borderRadius" ||
           field == "fadeInMs" || field == "fadeOutMs" || field == "speedMultiplier";
}

bool validateEditableNumericClipField(std::string_view field, double val, std::string& errOut) {
    if (!std::isfinite(val)) {
        errOut = "Field value must be finite: " + std::string(field);
        return false;
    }
    if (field == "opacity" && (val < 0.0 || val > 1.0)) {
        errOut = "opacity must be within [0, 1]";
        return false;
    }
    if (field == "volumeDb" && (val < -120.0 || val > 24.0)) {
        errOut = "volumeDb must be within [-120, 24]";
        return false;
    }
    if ((field == "borderRadius" || field == "fadeInMs" || field == "fadeOutMs") && val < 0.0) {
        errOut = std::string(field) + " must be non-negative";
        return false;
    }
    if (field == "speedMultiplier" && val <= 0.0) {
        errOut = "speedMultiplier must be positive";
        return false;
    }
    return true;
}

bool isValidAnimationObject(const Ordered& anim, std::string& errOut) {
    if (!anim.is_object()) {
        errOut = "Animation entry must be an object";
        return false;
    }
    if (!hasKey(anim, "id") || !isNonEmptyString(anim.at("id"))) {
        errOut = "Animation requires a non-empty string id";
        return false;
    }
    const std::string role = getStringOr(anim, "role");
    if (role != "in" && role != "out" && role != "emphasis" && role != "loop") {
        errOut = "Animation requires role 'in'|'out'|'emphasis'|'loop'";
        return false;
    }
    if (!hasKey(anim, "preset") || !isNonEmptyString(anim.at("preset"))) {
        errOut = "Animation requires a non-empty string preset";
        return false;
    }
    if (!hasKey(anim, "durationMs") || !isPositiveNumber(anim.at("durationMs"))) {
        errOut = "Animation requires a positive finite durationMs";
        return false;
    }
    return true;
}

Ordered* findCanonicalCurve(Ordered& clip, std::string_view prop) {
    if (isParamCurveProperty(prop)) {
        auto pcIt = clip.find("paramCurves");
        if (pcIt == clip.end() || !pcIt->is_array()) {
            return nullptr;
        }
        for (auto& c : *pcIt) {
            if (c.is_object() && getStringOr(c, "property") == prop) {
                return &c;
            }
        }
        return nullptr;
    }
    auto animIt = clip.find("animations");
    if (animIt == clip.end() || !animIt->is_array()) {
        return nullptr;
    }
    const auto kfIdx = findKeyframeAnimationIndex(*animIt);
    if (!kfIdx.has_value()) {
        return nullptr;
    }
    auto customIt = (*animIt)[*kfIdx].find("custom");
    if (customIt == (*animIt)[*kfIdx].end() || !customIt->is_object()) {
        return nullptr;
    }
    auto curvesIt = customIt->find("curves");
    if (curvesIt == customIt->end() || !curvesIt->is_array()) {
        return nullptr;
    }
    for (auto& c : *curvesIt) {
        if (c.is_object() && getStringOr(c, "property") == prop) {
            return &c;
        }
    }
    return nullptr;
}

void pruneEmptyKeyframeContainers(Ordered& clip) {
    if (auto pcIt = clip.find("paramCurves"); pcIt != clip.end() && pcIt->is_array()) {
        Ordered kept = Ordered::array();
        for (auto& c : *pcIt) {
            if (c.is_object() && hasKey(c, "keyframes") && c["keyframes"].is_array() && !c["keyframes"].empty()) {
                kept.push_back(std::move(c));
            }
        }
        if (kept.empty()) {
            clip.erase("paramCurves");
        } else {
            *pcIt = std::move(kept);
        }
    }
    if (auto animIt = clip.find("animations"); animIt != clip.end() && animIt->is_array()) {
        const auto kfIdx = findKeyframeAnimationIndex(*animIt);
        if (kfIdx.has_value()) {
            Ordered& anim = (*animIt)[*kfIdx];
            Ordered keptCurves = Ordered::array();
            if (hasKey(anim, "custom") && anim["custom"].is_object() &&
                hasKey(anim["custom"], "curves") && anim["custom"]["curves"].is_array()) {
                for (auto& c : anim["custom"]["curves"]) {
                    if (c.is_object() && hasKey(c, "keyframes") && c["keyframes"].is_array() && !c["keyframes"].empty()) {
                        keptCurves.push_back(std::move(c));
                    }
                }
            }
            if (keptCurves.empty()) {
                Ordered nextAnims = Ordered::array();
                for (std::size_t i = 0; i < animIt->size(); ++i) {
                    if (i != *kfIdx) {
                        nextAnims.push_back(std::move((*animIt)[i]));
                    }
                }
                if (nextAnims.empty()) {
                    clip.erase("animations");
                } else {
                    *animIt = std::move(nextAnims);
                }
            } else {
                anim["custom"]["curves"] = std::move(keptCurves);
            }
        }
    }
}

bool removeCanonicalCurve(Ordered& clip, std::string_view prop) {
    if (isParamCurveProperty(prop)) {
        auto pcIt = clip.find("paramCurves");
        if (pcIt == clip.end() || !pcIt->is_array()) {
            return false;
        }
        Ordered kept = Ordered::array();
        bool removed = false;
        for (auto& c : *pcIt) {
            if (c.is_object() && getStringOr(c, "property") == prop) {
                removed = true;
            } else {
                kept.push_back(std::move(c));
            }
        }
        if (!removed) {
            return false;
        }
        if (kept.empty()) {
            clip.erase("paramCurves");
        } else {
            *pcIt = std::move(kept);
        }
        return true;
    }
    auto animIt = clip.find("animations");
    if (animIt == clip.end() || !animIt->is_array()) {
        return false;
    }
    const auto kfIdx = findKeyframeAnimationIndex(*animIt);
    if (!kfIdx.has_value()) {
        return false;
    }
    Ordered& anim = (*animIt)[*kfIdx];
    if (!hasKey(anim, "custom") || !anim["custom"].is_object() ||
        !hasKey(anim["custom"], "curves") || !anim["custom"]["curves"].is_array()) {
        return false;
    }
    Ordered keptCurves = Ordered::array();
    bool removed = false;
    for (auto& c : anim["custom"]["curves"]) {
        if (c.is_object() && getStringOr(c, "property") == prop) {
            removed = true;
        } else {
            keptCurves.push_back(std::move(c));
        }
    }
    if (!removed) {
        return false;
    }
    if (keptCurves.empty()) {
        Ordered nextAnims = Ordered::array();
        for (std::size_t i = 0; i < animIt->size(); ++i) {
            if (i != *kfIdx) {
                nextAnims.push_back(std::move((*animIt)[i]));
            }
        }
        if (nextAnims.empty()) {
            clip.erase("animations");
        } else {
            *animIt = std::move(nextAnims);
        }
    } else {
        anim["custom"]["curves"] = std::move(keptCurves);
    }
    return true;
}

bool upsertCanonicalKeyframe(
    Ordered& clip,
    std::string_view prop,
    double atMs,
    double value,
    MintContext& mint,
    std::string& errOut) {
    const double dur = clipDurationMs(clip);
    const double t = toNormalizedT(dur, atMs);
    const double tol = keyTimeTolerance(dur);

    Ordered* curve = findCanonicalCurve(clip, prop);
    if (curve == nullptr) {
        Ordered newCurve = Ordered::object();
        newCurve["property"] = std::string(prop);
        newCurve["keyframes"] = Ordered::array();
        if (isParamCurveProperty(prop)) {
            Ordered& pcs = ensureArrayField(clip, "paramCurves");
            pcs.push_back(std::move(newCurve));
            curve = &pcs.back();
        } else {
            Ordered& anims = ensureArrayField(clip, "animations");
            auto kfIdx = findKeyframeAnimationIndex(anims);
            if (!kfIdx.has_value()) {
                const std::string animId = mint.nextId("anim");
                if (idExistsInArray(anims, animId)) {
                    errOut = "Minted animation ID already exists: " + animId;
                    return false;
                }
                Ordered anim = Ordered::object();
                anim["id"] = animId;
                anim["role"] = "emphasis";
                anim["preset"] = "custom";
                anim["durationMs"] = dur > 0.0 ? dur : 1.0;
                anim["delayMs"] = 0.0;
                anim["enabled"] = true;
                Ordered params = Ordered::object();
                params["keyframed"] = true;
                anim["params"] = std::move(params);
                Ordered custom = Ordered::object();
                custom["curves"] = Ordered::array();
                anim["custom"] = std::move(custom);
                anims.push_back(std::move(anim));
                kfIdx = anims.size() - 1U;
            }
            Ordered& kfAnim = anims[*kfIdx];
            if (!hasKey(kfAnim, "custom") || !kfAnim["custom"].is_object()) {
                kfAnim["custom"] = Ordered::object();
            }
            Ordered& curves = ensureArrayField(kfAnim["custom"], "curves");
            curves.push_back(std::move(newCurve));
            curve = &curves.back();
        }
    }

    Ordered& kfs = ensureArrayField(*curve, "keyframes");
    for (auto& kf : kfs) {
        if (kf.is_object() && std::abs(getDoubleOr(kf, "t", -10.0) - t) < tol) {
            kf["value"] = value;
            return true;
        }
    }
    Ordered kf = Ordered::object();
    kf["t"] = t;
    kf["value"] = value;
    kfs.push_back(std::move(kf));
    sortCanonicalKeyframes(kfs);
    return true;
}

template <typename Fn>
void forEachCanonicalCurve(Ordered& clip, std::string_view rowFilter, Fn&& fn) {
    if (auto pcIt = clip.find("paramCurves"); pcIt != clip.end() && pcIt->is_array()) {
        for (auto& curve : *pcIt) {
            if (!curve.is_object()) {
                continue;
            }
            const std::string prop = getStringOr(curve, "property");
            if (!rowFilter.empty() && prop != rowFilter) {
                continue;
            }
            fn(curve, prop, nullptr);
        }
    }
    if (auto animIt = clip.find("animations"); animIt != clip.end() && animIt->is_array()) {
        const auto kfIdx = findKeyframeAnimationIndex(*animIt);
        if (kfIdx.has_value()) {
            Ordered& anim = (*animIt)[*kfIdx];
            if (hasKey(anim, "custom") && anim["custom"].is_object() &&
                hasKey(anim["custom"], "curves") && anim["custom"]["curves"].is_array()) {
                for (auto& curve : anim["custom"]["curves"]) {
                    if (!curve.is_object()) {
                        continue;
                    }
                    const std::string prop = getStringOr(curve, "property");
                    if (!rowFilter.empty() && prop != rowFilter) {
                        continue;
                    }
                    fn(curve, prop, &anim);
                }
            }
        }
    }
}

bool checkOptionalAtMs(const Ordered& op, double& outAtMs, bool& hasAtMs) {
    hasAtMs = false;
    outAtMs = 0.0;
    const Ordered* val = findField(op, "atMs");
    if (val == nullptr || val->is_null()) {
        return true;
    }
    if (!isNonNegativeNumber(*val)) {
        return false;
    }
    hasAtMs = true;
    outAtMs = val->get<double>();
    return true;
}

OpExecResult opKeyframesInput(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string row = getStringOr(op, "row");
    const Ordered* inputVal = findField(op, "input");
    const Ordered* val = findField(op, "value");
    std::int64_t inputIdx = 0;
    double atMs = 0.0;
    bool hasAtMs = false;
    if (rawId.empty() || row.empty() || inputVal == nullptr || !isSignedInt(*inputVal, inputIdx) ||
        val == nullptr || !isFiniteNumber(*val) || !checkOptionalAtMs(op, atMs, hasAtMs)) {
        return makeOpError("invalid_argument", "keyframes.input requires clipId, row, integer input, finite value");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const Ordered before = clip;
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    const std::string prop = row + "." + std::to_string(inputIdx);
    std::string err;
    if (!upsertCanonicalKeyframe(clip, prop, hasAtMs ? atMs : 0.0, val->get<double>(), mint, err)) {
        return makeOpError("duplicate_id", err);
    }
    return OpExecResult{true, clip != before, {}, {}, std::move(mint.idMap)};
}

OpExecResult opKeyframesField(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string field = getStringOr(op, "field");
    const Ordered* val = findField(op, "value");
    double atMs = 0.0;
    bool hasAtMs = false;
    if (rawId.empty() || field.empty() || val == nullptr || !isFiniteNumber(*val) ||
        !checkOptionalAtMs(op, atMs, hasAtMs)) {
        return makeOpError("invalid_argument", "keyframes.field requires clipId, field, and finite value");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const Ordered before = clip;
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    if (hasAtMs) {
        std::string err;
        if (!upsertCanonicalKeyframe(clip, field, atMs, val->get<double>(), mint, err)) {
            return makeOpError("duplicate_id", err);
        }
    } else {
        if (!isEditableNumericClipField(field)) {
            return makeOpError("invalid_argument", "keyframes.field cannot modify non-editable field: " + field);
        }
        std::string valErr;
        if (!validateEditableNumericClipField(field, val->get<double>(), valErr)) {
            return makeOpError("invalid_argument", valErr);
        }
        clip[field] = *val;
    }
    return OpExecResult{true, clip != before, {}, {}, std::move(mint.idMap)};
}

OpExecResult opKeyframesStopwatch(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string row = getStringOr(op, "row");
    double atMs = 0.0;
    bool hasAtMs = false;
    if (rawId.empty() || row.empty() || !checkOptionalAtMs(op, atMs, hasAtMs)) {
        return makeOpError("invalid_argument", "keyframes.stopwatch requires clipId and row");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    if (removeCanonicalCurve(clip, row)) {
        return OpExecResult{true, true, {}, {}, Ordered::object()};
    }
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    const double initialVal = getDoubleOr(clip, row, 0.0);
    std::string err;
    if (!upsertCanonicalKeyframe(clip, row, hasAtMs ? atMs : 0.0, initialVal, mint, err)) {
        return makeOpError("duplicate_id", err);
    }
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opKeyframesToggle(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string row = getStringOr(op, "row");
    double atMs = 0.0;
    bool hasAtMs = false;
    if (rawId.empty() || row.empty() || !checkOptionalAtMs(op, atMs, hasAtMs)) {
        return makeOpError("invalid_argument", "keyframes.toggle requires clipId and row");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const double at = hasAtMs ? atMs : 0.0;
    const double dur = clipDurationMs(clip);
    const double t = toNormalizedT(dur, at);
    const double tol = keyTimeTolerance(dur);
    if (Ordered* curve = findCanonicalCurve(clip, row)) {
        Ordered& kfs = ensureArrayField(*curve, "keyframes");
        Ordered nextKfs = Ordered::array();
        bool removed = false;
        for (const auto& kf : kfs) {
            if (kf.is_object() && std::abs(getDoubleOr(kf, "t", -10.0) - t) < tol) {
                removed = true;
            } else {
                nextKfs.push_back(kf);
            }
        }
        if (removed) {
            kfs = std::move(nextKfs);
            pruneEmptyKeyframeContainers(clip);
            return OpExecResult{true, true, {}, {}, Ordered::object()};
        }
    }
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::string err;
    if (!upsertCanonicalKeyframe(clip, row, at, getDoubleOr(clip, row, 0.0), mint, err)) {
        return makeOpError("duplicate_id", err);
    }
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opKeyframesDelete(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string row = getStringOr(op, "row");
    double atMs = 0.0;
    bool hasAtMs = false;
    if (rawId.empty() || row.empty() || !checkOptionalAtMs(op, atMs, hasAtMs)) {
        return makeOpError("invalid_argument", "keyframes.delete requires clipId and row");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    if (!hasAtMs) {
        return OpExecResult{true, removeCanonicalCurve(clip, row), {}, {}, Ordered::object()};
    }
    Ordered* curve = findCanonicalCurve(clip, row);
    if (curve == nullptr) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    const double dur = clipDurationMs(clip);
    const double t = toNormalizedT(dur, atMs);
    const double tol = keyTimeTolerance(dur);
    Ordered& kfs = ensureArrayField(*curve, "keyframes");
    Ordered nextKfs = Ordered::array();
    for (const auto& kf : kfs) {
        if (!kf.is_object() || std::abs(getDoubleOr(kf, "t", -10.0) - t) >= tol) {
            nextKfs.push_back(kf);
        }
    }
    const bool changed = (nextKfs.size() != kfs.size());
    if (changed) {
        kfs = std::move(nextKfs);
        pruneEmptyKeyframeContainers(clip);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesKey(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "clipId");
    std::vector<std::string> rows;
    const Ordered* atVal = findField(op, "atMs");
    if (rawId.empty() || !hasKey(op, "rows") || !readUniqueStringArray(op.at("rows"), rows, false) ||
        atVal == nullptr || !isNonNegativeNumber(*atVal)) {
        return makeOpError("invalid_argument", "keyframes.key requires clipId, non-empty unique rows, non-negative atMs");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const Ordered before = clip;
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    for (const auto& r : rows) {
        std::string err;
        if (!upsertCanonicalKeyframe(clip, r, atVal->get<double>(), getDoubleOr(clip, r, 0.0), mint, err)) {
            return makeOpError("duplicate_id", err);
        }
    }
    return OpExecResult{true, clip != before, {}, {}, std::move(mint.idMap)};
}

OpExecResult opKeyframesMove(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* fromVal = findField(op, "fromMs");
    const Ordered* toVal = findField(op, "toMs");
    if (rawId.empty() || fromVal == nullptr || toVal == nullptr ||
        !isNonNegativeNumber(*fromVal) || !isNonNegativeNumber(*toVal)) {
        return makeOpError("invalid_argument", "keyframes.move requires clipId, non-negative fromMs and toMs");
    }
    const std::string rowFilter = getStringOr(op, "row");
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const double dur = clipDurationMs(clip);
    const double fromT = toNormalizedT(dur, fromVal->get<double>());
    const double toT = toNormalizedT(dur, toVal->get<double>());
    const double tol = keyTimeTolerance(dur);
    bool changed = false;

    forEachCanonicalCurve(clip, rowFilter, [&](Ordered& curve, std::string_view, Ordered*) {
        if (!hasKey(curve, "keyframes") || !curve["keyframes"].is_array()) {
            return;
        }
        Ordered& kfs = curve["keyframes"];
        std::optional<Ordered> moving;
        for (const auto& kf : kfs) {
            if (kf.is_object() && std::abs(getDoubleOr(kf, "t", -10.0) - fromT) < tol) {
                moving = kf;
                break;
            }
        }
        if (!moving.has_value()) {
            return;
        }
        Ordered nextKfs = Ordered::array();
        for (const auto& kf : kfs) {
            if (!kf.is_object()) {
                continue;
            }
            const double kt = getDoubleOr(kf, "t", -10.0);
            if (std::abs(kt - fromT) < tol || std::abs(kt - toT) < tol) {
                continue;
            }
            nextKfs.push_back(kf);
        }
        (*moving)["t"] = toT;
        nextKfs.push_back(std::move(*moving));
        sortCanonicalKeyframes(nextKfs);
        if (nextKfs != kfs) {
            kfs = std::move(nextKfs);
            changed = true;
        }
    });
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesEasing(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string easing = getStringOr(op, "easing");
    const Ordered* atVal = findField(op, "atMs");
    if (rawId.empty() || easing.empty() || atVal == nullptr || !isNonNegativeNumber(*atVal)) {
        return makeOpError("invalid_argument", "keyframes.easing requires clipId, easing, and non-negative atMs");
    }
    const std::string rowFilter = getStringOr(op, "row");
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const double dur = clipDurationMs(clip);
    const double t = toNormalizedT(dur, atVal->get<double>());
    const double tol = keyTimeTolerance(dur);
    bool changed = false;

    forEachCanonicalCurve(clip, rowFilter, [&](Ordered& curve, std::string_view, Ordered* ownerAnim) {
        if (!hasKey(curve, "keyframes") || !curve["keyframes"].is_array()) {
            return;
        }
        const std::string animOverride = (ownerAnim != nullptr) ? getStringOr(*ownerAnim, "easing") : std::string{};
        for (auto& kf : curve["keyframes"]) {
            if (!kf.is_object()) {
                continue;
            }
            if (std::abs(getDoubleOr(kf, "t", -10.0) - t) < tol) {
                if (getStringOr(kf, "easing") != easing) {
                    kf["easing"] = easing;
                    changed = true;
                }
            } else if (!animOverride.empty() && !hasKey(kf, "easing")) {
                kf["easing"] = animOverride;
                changed = true;
            }
        }
        if (ownerAnim != nullptr && hasKey(*ownerAnim, "easing")) {
            ownerAnim->erase("easing");
            changed = true;
        }
    });
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesAnimations(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* animsVal = findField(op, "animations");
    if (rawId.empty() || animsVal == nullptr || (!animsVal->is_null() && !animsVal->is_array())) {
        return makeOpError("invalid_argument", "keyframes.animations requires clipId and animations (array or null)");
    }
    if (animsVal->is_array()) {
        std::unordered_set<std::string> seenIds;
        for (const auto& anim : *animsVal) {
            std::string valErr;
            if (!isValidAnimationObject(anim, valErr)) {
                return makeOpError("invalid_argument", valErr);
            }
            const std::string aid = getStringOr(anim, "id");
            if (!seenIds.insert(aid).second) {
                return makeOpError("duplicate_id", "Duplicate animation ID: " + aid);
            }
        }
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const Ordered before = clip;
    if (animsVal->is_null()) {
        clip.erase("animations");
    } else {
        clip["animations"] = *animsVal;
    }
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesMoveMany(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* keysVal = findField(op, "keys");
    const Ordered* deltaVal = findField(op, "deltaMs");
    if (rawId.empty() || keysVal == nullptr || !keysVal->is_array() || keysVal->empty() ||
        deltaVal == nullptr || !isFiniteNumber(*deltaVal)) {
        return makeOpError("invalid_argument", "keyframes.moveMany requires clipId, non-empty keys, finite deltaMs");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const double dur = clipDurationMs(clip);
    const double tol = keyTimeTolerance(dur);
    const double delta = deltaVal->get<double>();

    struct KeyReq {
        std::string row;
        double origT;
    };
    std::vector<KeyReq> reqs;
    reqs.reserve(keysVal->size());
    for (const auto& k : *keysVal) {
        if (!k.is_object()) {
            continue;
        }
        const std::string row = hasKey(k, "row") ? getStringOr(k, "row") : getStringOr(k, "property");
        const double atMs = hasKey(k, "timeMs") ? getDoubleOr(k, "timeMs", -1.0) : getDoubleOr(k, "atMs", -1.0);
        if (atMs < 0.0 || !std::isfinite(atMs)) {
            continue;
        }
        reqs.push_back({row, toNormalizedT(dur, atMs)});
    }
    if (reqs.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    bool changed = false;
    // Resolve every key against immutable original positions first, update each at most once, then sort (CPP-111).
    forEachCanonicalCurve(clip, {}, [&](Ordered& curve, std::string_view prop, Ordered*) {
        if (!hasKey(curve, "keyframes") || !curve["keyframes"].is_array()) {
            return;
        }
        Ordered& kfs = curve["keyframes"];
        const Ordered origKfs = kfs;
        std::vector<bool> matched(origKfs.size(), false);
        bool anyMatched = false;
        for (std::size_t i = 0; i < origKfs.size(); ++i) {
            if (!origKfs[i].is_object()) {
                continue;
            }
            const double origT = getDoubleOr(origKfs[i], "t", -10.0);
            for (const auto& req : reqs) {
                if ((req.row.empty() || req.row == prop) && std::abs(origT - req.origT) < tol) {
                    matched[i] = true;
                    anyMatched = true;
                    break;
                }
            }
        }
        if (!anyMatched) {
            return;
        }
        Ordered nextKfs = Ordered::array();
        for (std::size_t i = 0; i < origKfs.size(); ++i) {
            if (!origKfs[i].is_object()) {
                continue;
            }
            Ordered copy = origKfs[i];
            if (matched[i]) {
                const double origMs = getDoubleOr(origKfs[i], "t", 0.0) * dur;
                const double destT = toNormalizedT(dur, std::max(0.0, origMs + delta));
                copy["t"] = destT;
            }
            nextKfs.push_back(std::move(copy));
        }
        sortCanonicalKeyframes(nextKfs);
        if (nextKfs != kfs) {
            kfs = std::move(nextKfs);
            changed = true;
        }
    });
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesEasingMany(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* keysVal = findField(op, "keys");
    const std::string easing = getStringOr(op, "easing");
    if (rawId.empty() || keysVal == nullptr || !keysVal->is_array() || keysVal->empty() || easing.empty()) {
        return makeOpError("invalid_argument", "keyframes.easingMany requires clipId, non-empty keys, easing");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const double dur = clipDurationMs(clip);
    const double tol = keyTimeTolerance(dur);
    bool changed = false;
    for (const auto& k : *keysVal) {
        if (!k.is_object()) {
            continue;
        }
        const std::string row = hasKey(k, "row") ? getStringOr(k, "row") : getStringOr(k, "property");
        const double atMs = hasKey(k, "timeMs") ? getDoubleOr(k, "timeMs", -1.0) : getDoubleOr(k, "atMs", -1.0);
        if (atMs < 0.0 || !std::isfinite(atMs)) {
            continue;
        }
        const double t = toNormalizedT(dur, atMs);
        forEachCanonicalCurve(clip, row, [&](Ordered& curve, std::string_view, Ordered*) {
            if (!hasKey(curve, "keyframes") || !curve["keyframes"].is_array()) {
                return;
            }
            for (auto& kf : curve["keyframes"]) {
                if (kf.is_object() && std::abs(getDoubleOr(kf, "t", -10.0) - t) < tol &&
                    getStringOr(kf, "easing") != easing) {
                    kf["easing"] = easing;
                    changed = true;
                }
            }
        });
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesDeleteMany(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* keysVal = findField(op, "keys");
    if (rawId.empty() || keysVal == nullptr || !keysVal->is_array() || keysVal->empty()) {
        return makeOpError("invalid_argument", "keyframes.deleteMany requires clipId and non-empty keys");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const double dur = clipDurationMs(clip);
    const double tol = keyTimeTolerance(dur);
    bool changed = false;
    for (const auto& k : *keysVal) {
        if (!k.is_object()) {
            continue;
        }
        const std::string row = hasKey(k, "row") ? getStringOr(k, "row") : getStringOr(k, "property");
        const double atMs = hasKey(k, "timeMs") ? getDoubleOr(k, "timeMs", -1.0) : getDoubleOr(k, "atMs", -1.0);
        if (atMs < 0.0 || !std::isfinite(atMs)) {
            continue;
        }
        const double t = toNormalizedT(dur, atMs);
        forEachCanonicalCurve(clip, row, [&](Ordered& curve, std::string_view, Ordered*) {
            if (!hasKey(curve, "keyframes") || !curve["keyframes"].is_array()) {
                return;
            }
            Ordered& kfs = curve["keyframes"];
            Ordered nextKfs = Ordered::array();
            for (const auto& kf : kfs) {
                if (kf.is_object() && std::abs(getDoubleOr(kf, "t", -10.0) - t) < tol) {
                    changed = true;
                } else {
                    nextKfs.push_back(kf);
                }
            }
            kfs = std::move(nextKfs);
        });
    }
    if (changed) {
        pruneEmptyKeyframeContainers(clip);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesBypass(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string group = getStringOr(op, "group");
    const Ordered* enabledVal = findField(op, "enabled");
    if (rawId.empty() || group.empty() || enabledVal == nullptr || !enabledVal->is_boolean()) {
        return makeOpError("invalid_argument", "keyframes.bypass requires clipId, group, and boolean enabled");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    const Ordered before = clip;
    if (!hasKey(clip, "bypassedFixedEffects") || !clip["bypassedFixedEffects"].is_object()) {
        clip["bypassedFixedEffects"] = Ordered::object();
    }
    if (enabledVal->get<bool>()) {
        clip["bypassedFixedEffects"][group] = true;
    } else {
        clip["bypassedFixedEffects"].erase(group);
        if (clip["bypassedFixedEffects"].empty()) {
            clip.erase("bypassedFixedEffects");
        }
    }
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

// ── 9. MIDI Handlers (9) ────────────────────────────────────────────────────

OpExecResult opMidiSetNotes(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* notesVal = findField(op, "notes");
    if (rawId.empty() || notesVal == nullptr || !notesVal->is_array()) {
        return makeOpError("invalid_argument", "midi.setNotes requires clipId and notes array");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered nextNotes = *notesVal;
    sortMidiNotes(nextNotes);
    Ordered& clip = clips[idx.index];
    const Ordered before = clip;
    clip.erase("pattern");
    clip["notes"] = std::move(nextNotes);
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opMidiSetControllers(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* ctrlVal = findField(op, "controllers");
    if (rawId.empty() || ctrlVal == nullptr || !ctrlVal->is_array()) {
        return makeOpError("invalid_argument", "midi.setControllers requires clipId and controllers array");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    const Ordered before = clip;
    clip["controllers"] = *ctrlVal;
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opMidiSetEvents(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* notesVal = findField(op, "notes");
    const Ordered* ctrlVal = findField(op, "controllers");
    if (rawId.empty() || notesVal == nullptr || !notesVal->is_array() ||
        ctrlVal == nullptr || !ctrlVal->is_array()) {
        return makeOpError("invalid_argument", "midi.setEvents requires clipId, notes array, and controllers array");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered nextNotes = *notesVal;
    sortMidiNotes(nextNotes);
    Ordered& clip = clips[idx.index];
    const Ordered before = clip;
    clip.erase("pattern");
    clip["notes"] = std::move(nextNotes);
    clip["controllers"] = *ctrlVal;
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opMidiMoveNotes(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    if (rawId.empty()) {
        return makeOpError("invalid_argument", "midi.moveNotes requires clipId");
    }
    const Ordered* notesVal = findField(op, "notes");
    const Ordered* idsVal = findField(op, "noteIds");
    const Ordered* dtVal = findField(op, "deltaTick");
    const Ordered* dpVal = findField(op, "deltaPitch");

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }

    if (notesVal != nullptr) {
        if (!notesVal->is_array() || idsVal != nullptr || dtVal != nullptr || dpVal != nullptr) {
            return makeOpError("invalid_argument", "midi.moveNotes with notes forbids noteIds, deltaTick, deltaPitch");
        }
        Ordered nextNotes = *notesVal;
        sortMidiNotes(nextNotes);
        Ordered& clip = clips[idx.index];
        const Ordered before = clip;
        clip["notes"] = std::move(nextNotes);
        return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
    }

    std::vector<std::string> noteIds;
    if (idsVal == nullptr || !readUniqueStringArray(*idsVal, noteIds, false) ||
        dtVal == nullptr || !isFiniteNumber(*dtVal) ||
        dpVal == nullptr || !isFiniteNumber(*dpVal)) {
        return makeOpError("invalid_argument", "midi.moveNotes requires notes or (noteIds, deltaTick, deltaPitch)");
    }

    Ordered& clip = clips[idx.index];
    Ordered& notes = ensureArrayField(clip, "notes");
    std::unordered_set<std::string> targetSet(noteIds.begin(), noteIds.end());
    const double dt = dtVal->get<double>();
    const double dp = dpVal->get<double>();
    const Ordered before = notes;
    for (auto& n : notes) {
        if (targetSet.find(getStringOr(n, "id")) == targetSet.end()) {
            continue;
        }
        n["startTick"] = std::max(0.0, getDoubleOr(n, "startTick", 0.0) + dt);
        n["pitch"] = std::clamp(getDoubleOr(n, "pitch", 60.0) + dp, 0.0, 127.0);
    }
    sortMidiNotes(notes);
    return OpExecResult{true, notes != before, {}, {}, Ordered::object()};
}

OpExecResult opMidiResizeNotes(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    if (rawId.empty()) {
        return makeOpError("invalid_argument", "midi.resizeNotes requires clipId");
    }
    const Ordered* notesVal = findField(op, "notes");
    const Ordered* idsVal = findField(op, "noteIds");
    const Ordered* dtVal = findField(op, "deltaTick");
    const Ordered* minVal = findField(op, "minTick");

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }

    if (notesVal != nullptr) {
        if (!notesVal->is_array() || idsVal != nullptr || dtVal != nullptr || minVal != nullptr) {
            return makeOpError("invalid_argument", "midi.resizeNotes with notes forbids noteIds, deltaTick, minTick");
        }
        Ordered nextNotes = *notesVal;
        sortMidiNotes(nextNotes);
        Ordered& clip = clips[idx.index];
        const Ordered before = clip;
        clip["notes"] = std::move(nextNotes);
        return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
    }

    std::vector<std::string> noteIds;
    if (idsVal == nullptr || !readUniqueStringArray(*idsVal, noteIds, false) ||
        dtVal == nullptr || !isFiniteNumber(*dtVal) ||
        minVal == nullptr || !isPositiveNumber(*minVal)) {
        return makeOpError("invalid_argument", "midi.resizeNotes requires notes or (noteIds, deltaTick, positive minTick)");
    }

    Ordered& clip = clips[idx.index];
    Ordered& notes = ensureArrayField(clip, "notes");
    std::unordered_set<std::string> targetSet(noteIds.begin(), noteIds.end());
    std::int64_t dtInt = 0;
    std::int64_t minTickInt = 1;
    if (!doubleToInt64Checked(dtVal->get<double>(), dtInt) ||
        !doubleToInt64Checked(minVal->get<double>(), minTickInt) || minTickInt < 1) {
        return makeOpError("invalid_argument", "midi.resizeNotes deltaTick/minTick out of representable range");
    }
    const Ordered before = notes;
    for (auto& n : notes) {
        if (targetSet.find(getStringOr(n, "id")) == targetSet.end()) {
            continue;
        }
        const std::int64_t curDur = hasKey(n, "durationTick") ? noteDurationTickOf(n) : minTickInt;
        const std::int64_t nextDur = (dtInt > 0 && curDur > std::numeric_limits<std::int64_t>::max() - dtInt)
                                         ? std::numeric_limits<std::int64_t>::max()
                                         : std::max(minTickInt, curDur + dtInt);
        n["durationTick"] = nextDur;
        n.erase("durationTicks");
    }
    return OpExecResult{true, notes != before, {}, {}, Ordered::object()};
}

OpExecResult opMidiSetNoteVelocities(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* notesVal = findField(op, "notes");
    if (rawId.empty() || notesVal == nullptr || !notesVal->is_array()) {
        return makeOpError("invalid_argument", "midi.setNoteVelocities requires clipId and notes array");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    Ordered& notes = ensureArrayField(clip, "notes");
    std::unordered_map<std::string, Ordered> patches;
    for (const auto& p : *notesVal) {
        if (p.is_object() && !getStringOr(p, "id").empty()) {
            patches[getStringOr(p, "id")] = p;
        }
    }
    const Ordered before = notes;
    for (auto& n : notes) {
        const auto it = patches.find(getStringOr(n, "id"));
        if (it != patches.end() && hasKey(it->second, "velocity")) {
            n["velocity"] = it->second.at("velocity");
        }
    }
    return OpExecResult{true, notes != before, {}, {}, Ordered::object()};
}

OpExecResult opMidiAddNotes(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* notesVal = findField(op, "notes");
    if (rawId.empty() || notesVal == nullptr || !notesVal->is_array()) {
        return makeOpError("invalid_argument", "midi.addNotes requires clipId and notes array");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    if (notesVal->empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    Ordered& clip = clips[idx.index];
    clip.erase("pattern");
    Ordered& notes = ensureArrayField(clip, "notes");
    std::size_t idxNote = 0;
    for (const auto& entry : *notesVal) {
        if (!entry.is_object()) {
            continue;
        }
        Ordered n = entry;
        if (getStringOr(n, "id").empty()) {
            n["id"] = mint.nextId("note." + std::to_string(idxNote));
        }
        ++idxNote;
        notes.push_back(std::move(n));
    }
    sortMidiNotes(notes);
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opMidiRemoveNotes(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    std::vector<std::string> noteIds;
    if (rawId.empty() || !hasKey(op, "noteIds") || !readUniqueStringArray(op.at("noteIds"), noteIds, false)) {
        return makeOpError("invalid_argument", "midi.removeNotes requires clipId and non-empty unique noteIds");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (!hasKey(clip, "notes") || !clip["notes"].is_array()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    std::unordered_set<std::string> rem(noteIds.begin(), noteIds.end());
    Ordered next = Ordered::array();
    for (const auto& n : clip["notes"]) {
        if (rem.find(getStringOr(n, "id")) == rem.end()) {
            next.push_back(n);
        }
    }
    const bool changed = (next.size() != clip["notes"].size());
    if (changed) {
        clip["notes"] = std::move(next);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opMidiPatchNotes(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* notesVal = findField(op, "notes");
    if (rawId.empty() || notesVal == nullptr || !notesVal->is_array()) {
        return makeOpError("invalid_argument", "midi.patchNotes requires clipId and notes array");
    }
    std::unordered_set<std::string> removeIds;
    if (!readOptionalUniqueSet(op, "noteIds", removeIds)) {
        return makeOpError("invalid_argument", "midi.patchNotes.noteIds must be unique non-empty strings");
    }
    const Ordered* addedVal = findField(op, "addedNotes");
    if (addedVal != nullptr && !addedVal->is_array()) {
        return makeOpError("invalid_argument", "midi.patchNotes.addedNotes must be an array");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }

    Ordered& clip = clips[idx.index];
    Ordered& notes = ensureArrayField(clip, "notes");
    const Ordered before = notes;

    std::unordered_map<std::string, Ordered> updates;
    for (const auto& u : *notesVal) {
        if (u.is_object() && !getStringOr(u, "id").empty()) {
            updates[getStringOr(u, "id")] = u;
        }
    }

    Ordered next = Ordered::array();
    for (auto n : notes) {
        const std::string nid = getStringOr(n, "id");
        if (removeIds.find(nid) != removeIds.end()) {
            continue;
        }
        const auto it = updates.find(nid);
        if (it != updates.end()) {
            for (const auto& [k, v] : it->second.items()) {
                n[k] = v;
            }
        }
        next.push_back(std::move(n));
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    if (addedVal != nullptr) {
        std::size_t addIdx = 0;
        for (const auto& a : *addedVal) {
            if (!a.is_object()) {
                continue;
            }
            Ordered copy = a;
            if (getStringOr(copy, "id").empty()) {
                copy["id"] = mint.nextId("note." + std::to_string(addIdx));
            }
            ++addIdx;
            next.push_back(std::move(copy));
        }
    }
    sortMidiNotes(next);
    const bool changed = (next != before);
    if (changed) {
        notes = std::move(next);
    }
    return OpExecResult{true, changed, {}, {}, std::move(mint.idMap)};
}

// ── 10. Clipboard Handlers (6) ──────────────────────────────────────────────

OpExecResult opPasteImpl(
    Ordered& doc,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::string_view defaultMode) {
    const Ordered* clipsVal = findField(op, "clips");
    const Ordered* atVal = findField(op, "atMs");
    if (clipsVal == nullptr || !clipsVal->is_array() || clipsVal->empty() ||
        atVal == nullptr || !isNonNegativeNumber(*atVal)) {
        return makeOpError("invalid_argument", "paste requires non-empty clips array and non-negative atMs");
    }
    const std::string mode = getStringOr(op, "mode", defaultMode);
    if (mode != "overwrite" && mode != "insert" && mode != "overlap") {
        return makeOpError("invalid_argument", "paste.mode must be overwrite|insert|overlap");
    }
    std::unordered_set<std::string> untargeted;
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "untargetedTrackIds", untargeted, trErrCode, trErrMsg) ||
        !resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }

    const Ordered* tracksPtr = findField(doc, "tracks");
    const Ordered emptyTracks = Ordered::array();
    const Ordered& tracksRef = (tracksPtr != nullptr && tracksPtr->is_array()) ? *tracksPtr : emptyTracks;
    const std::vector<std::string> allTrackIds = collectRowIds(tracksRef);

    // Pre-build eligible destination track info (exists, unlocked, not excluded).
    std::unordered_map<std::string, std::string> eligibleTrackTypes;
    for (const auto& t : tracksRef) {
        if (!t.is_object()) {
            continue;
        }
        const std::string tid = getStringOr(t, "id");
        if (tid.empty() || getBoolOr(t, "locked", false) || untargeted.find(tid) != untargeted.end()) {
            continue;
        }
        eligibleTrackTypes.emplace(tid, getStringOr(t, "type"));
    }

    std::unordered_set<std::string> seenSrcIds;
    std::vector<std::pair<const Ordered*, std::string>> eligibleSrcClips;
    double minStart = std::numeric_limits<double>::infinity();
    for (const auto& c : *clipsVal) {
        if (!c.is_object()) {
            return makeOpError("invalid_argument", "Clipboard clip must be an object");
        }
        const std::string id = getStringOr(c, "id");
        const std::string rawTid = getStringOr(c, "trackId");
        const Ordered* sVal = findField(c, "startMs");
        const Ordered* dVal = findField(c, "durationMs");
        if (id.empty() || !seenSrcIds.insert(id).second || rawTid.empty() ||
            sVal == nullptr || !isNonNegativeNumber(*sVal) ||
            dVal == nullptr || !isNonNegativeNumber(*dVal)) {
            return makeOpError("invalid_argument", "Clipboard clips must have unique id, trackId, non-negative startMs/durationMs");
        }
        const auto resolvedTrack = resolveIdInListStatus(rawTid, allTrackIds);
        if (resolvedTrack.status == IdResolveStatus::Ambiguous) {
            return makeOpError("ambiguous_id", "Ambiguous track ID prefix: " + rawTid);
        }
        if (resolvedTrack.status != IdResolveStatus::Ok) {
            continue;
        }
        const auto eligibleIt = eligibleTrackTypes.find(resolvedTrack.id);
        if (eligibleIt == eligibleTrackTypes.end()) {
            continue;
        }
        const std::string mt = getStringOr(c, "mediaType");
        if (!mt.empty() && !clipFitsTrack(mt, eligibleIt->second)) {
            continue;
        }
        minStart = std::min(minStart, sVal->get<double>());
        eligibleSrcClips.emplace_back(&c, resolvedTrack.id);
    }

    if (eligibleSrcClips.empty()) {
        return makeOpError("conflict", "No eligible destination track for paste");
    }

    const double shiftMs = atVal->get<double>() - minStart;
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::unordered_map<std::string, std::string> idRemap;
    std::unordered_map<std::string, std::string> linkRemap;
    std::vector<Ordered> pasted;
    std::unordered_set<std::string> pastedIds;
    Ordered& clips = ensureArrayField(doc, "clips");

    for (const auto& [srcPtr, resolvedTid] : eligibleSrcClips) {
        const Ordered& src = *srcPtr;
        Ordered copy = src;
        const std::string oldId = getStringOr(src, "id");
        const std::string newId = mint.nextId(oldId);
        if (idExistsInArray(clips, newId) || pastedIds.find(newId) != pastedIds.end()) {
            return makeOpError("duplicate_id", "Minted clip ID already exists: " + newId);
        }
        idRemap[oldId] = newId;
        pastedIds.insert(newId);
        copy["id"] = newId;
        copy["trackId"] = resolvedTid;
        copy["startMs"] = std::max(0.0, clipStartMs(src) + shiftMs);
        if (!hasKey(copy, "name")) {
            copy["name"] = "";
        }
        if (!hasKey(copy, "sourceType")) {
            copy["sourceType"] = "generated";
        }
        if (!hasKey(copy, "status")) {
            copy["status"] = "draft";
        }
        if (!hasKey(copy, "locked")) {
            copy["locked"] = false;
        }
        if (!hasKey(copy, "versions")) {
            copy["versions"] = Ordered::array();
        }
        pasted.push_back(std::move(copy));
    }
    for (auto& c : pasted) {
        const std::string pid = getStringOr(c, "parentId");
        if (!pid.empty()) {
            const auto it = idRemap.find(pid);
            if (it != idRemap.end()) {
                c["parentId"] = it->second;
            } else {
                c.erase("parentId");
            }
        }
        const std::string lid = getStringOr(c, "linkId");
        if (!lid.empty()) {
            auto it = linkRemap.find(lid);
            if (it == linkRemap.end()) {
                it = linkRemap.emplace(lid, mint.nextId()).first;
            }
            c["linkId"] = it->second;
        }
    }

    Ordered combined = clips;
    for (auto& p : pasted) {
        combined.push_back(std::move(p));
    }
    Ordered resolvedClips;
    std::string dropErr;
    if (!resolveDropOnClips(doc, combined, pastedIds, mode, syncLockOff, mint, resolvedClips, dropErr)) {
        return makeOpError("invalid_argument", dropErr);
    }
    clips = std::move(resolvedClips);
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opPaste(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    return opPasteImpl(doc, op, idSeed, batchOpIndex, "overwrite");
}

OpExecResult opPasteInsert(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    return opPasteImpl(doc, op, idSeed, batchOpIndex, "insert");
}

OpExecResult opPasteAttributes(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::vector<std::string> selectedIds;
    std::vector<std::string> groups;
    const Ordered* srcVal = findField(op, "source");
    if (!hasKey(op, "selectedIds") || !readUniqueStringArray(op.at("selectedIds"), selectedIds, false) ||
        !hasKey(op, "groups") || !readUniqueStringArray(op.at("groups"), groups, false) ||
        srcVal == nullptr || !srcVal->is_object() || srcVal->empty()) {
        return makeOpError("invalid_argument", "pasteAttributes requires selectedIds, non-empty source, and groups");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    bool changed = false;

    const auto copyField = [&](Ordered& dst, std::string_view field) {
        const Ordered* v = findField(*srcVal, field);
        if (v != nullptr) {
            dst[std::string(field)] = *v;
        }
    };

    for (const auto& sid : selectedIds) {
        const auto idx = findClipIndex(clips, sid);
        if (!idx.ok()) {
            return makeClipIndexError(idx, sid, "Clip not found: " + sid);
        }
        Ordered& dst = clips[idx.index];
        if (isClipLocked(doc, dst)) {
            continue;
        }
        const Ordered before = dst;
        for (const auto& g : groups) {
            if (g == "transform" || g == "motion") {
                copyField(dst, "transform");
            } else if (g == "crop") {
                copyField(dst, "crop");
            } else if (g == "mask") {
                copyField(dst, "mask");
            } else if (g == "opacity") {
                copyField(dst, "opacity");
                copyField(dst, "blendMode");
            } else if (g == "audio" || g == "volume") {
                copyField(dst, "volumeDb");
                copyField(dst, "audioEffects");
            } else if (g == "fades") {
                copyField(dst, "fadeInMs");
                copyField(dst, "fadeOutMs");
                copyField(dst, "fadeInShape");
                copyField(dst, "fadeOutShape");
            } else if (g == "effects") {
                copyField(dst, "effects");
            } else if (g == "animations" || g == "keyframes") {
                copyField(dst, "animations");
                copyField(dst, "paramCurves");
            } else if (g == "speed") {
                copyField(dst, "speedMultiplier");
            } else if (g == "transition") {
                copyField(dst, "transitionIn");
            } else if (g == "caption") {
                copyField(dst, "caption");
            } else {
                return makeOpError("invalid_argument", "Unknown or non-editable pasteAttributes group: " + g);
            }
        }
        std::string valErr;
        if (!validateClipRow(dst, valErr)) {
            return makeOpError("invalid_argument", valErr);
        }
        if (dst != before) {
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opDuplicateImpl(
    Ordered& doc,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    bool withGap) {
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    std::string selErrCode;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr, &selErrCode)) {
        return makeOpError(selErrCode, selErr);
    }
    const std::string mode = getStringOr(op, "mode", "overlap");
    if (mode != "overwrite" && mode != "insert" && mode != "overlap") {
        return makeOpError("invalid_argument", "duplicate.mode must be overwrite|insert|overlap");
    }
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }

    const bool linked = getBoolOr(op, "linked", true);
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto unitIds = expandMoveUnitIds(clips, selectedIds, linked);

    std::vector<Ordered> sources;
    double minStart = std::numeric_limits<double>::infinity();
    double maxEnd = 0.0;
    for (const auto& c : clips) {
        if (unitIds.find(getStringOr(c, "id")) != unitIds.end()) {
            sources.push_back(c);
            minStart = std::min(minStart, clipStartMs(c));
            maxEnd = std::max(maxEnd, clipEndMs(c));
        }
    }
    if (sources.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const double spanMs = maxEnd - minStart;
    double shiftMs = spanMs;
    if (withGap) {
        shiftMs = spanMs + kDuplicateGapMs;
    } else if (const Ordered* offVal = findField(op, "offsetMs")) {
        if (!isFiniteNumber(*offVal)) {
            return makeOpError("invalid_argument", "duplicate.offsetMs must be finite");
        }
        shiftMs = spanMs + offVal->get<double>();
    }
    if (!std::isfinite(shiftMs)) {
        return makeOpError("invalid_argument", "duplicate shift is not finite");
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::unordered_map<std::string, std::string> idRemap;
    std::unordered_map<std::string, std::string> linkRemap;
    std::vector<Ordered> copies;
    std::unordered_set<std::string> copyIds;

    for (const auto& src : sources) {
        Ordered copy = src;
        const std::string oldId = getStringOr(src, "id");
        const std::string newId = mint.nextId(oldId);
        if (idExistsInArray(clips, newId) || copyIds.find(newId) != copyIds.end()) {
            return makeOpError("duplicate_id", "Minted clip ID already exists: " + newId);
        }
        idRemap[oldId] = newId;
        copyIds.insert(newId);
        copy["id"] = newId;
        const double nextStart = std::max(0.0, clipStartMs(src) + shiftMs);
        if (!std::isfinite(nextStart)) {
            return makeOpError("invalid_argument", "duplicate startMs is not finite");
        }
        copy["startMs"] = nextStart;
        copies.push_back(std::move(copy));
    }
    for (auto& c : copies) {
        const std::string pid = getStringOr(c, "parentId");
        if (!pid.empty()) {
            const auto it = idRemap.find(pid);
            if (it != idRemap.end()) {
                c["parentId"] = it->second;
            } else {
                c.erase("parentId");
            }
        }
        const std::string lid = getStringOr(c, "linkId");
        if (!lid.empty()) {
            auto it = linkRemap.find(lid);
            if (it == linkRemap.end()) {
                it = linkRemap.emplace(lid, mint.nextId()).first;
            }
            c["linkId"] = it->second;
        }
    }

    Ordered combined = clips;
    for (auto& c : copies) {
        combined.push_back(std::move(c));
    }
    Ordered resolvedClips;
    std::string dropErr;
    if (!resolveDropOnClips(doc, combined, copyIds, mode, syncLockOff, mint, resolvedClips, dropErr)) {
        return makeOpError("invalid_argument", dropErr);
    }
    clips = std::move(resolvedClips);
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opDuplicate(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    return opDuplicateImpl(doc, op, idSeed, batchOpIndex, false);
}

OpExecResult opDuplicateWithGap(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    return opDuplicateImpl(doc, op, idSeed, batchOpIndex, true);
}

OpExecResult opAltDragCopy(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const Ordered* deltaVal = findField(op, "deltaMs");
    if (!hasKey(op, "clipId") || !isNonEmptyString(op.at("clipId")) ||
        deltaVal == nullptr || !isFiniteNumber(*deltaVal)) {
        return makeOpError("invalid_argument", "altDragCopy requires clipId and finite deltaMs");
    }
    const std::string mode = getStringOr(op, "mode", "overlap");
    if (mode != "overwrite" && mode != "insert" && mode != "overlap") {
        return makeOpError("invalid_argument", "altDragCopy.mode must be overwrite|insert|overlap");
    }
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    std::string selErrCode;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr, &selErrCode)) {
        return makeOpError(selErrCode, selErr);
    }

    std::string toTrackId = getStringOr(op, "toTrackId");
    if (!toTrackId.empty()) {
        const Ordered& tracks = ensureArrayField(doc, "tracks");
        const auto tidx = findTrackIndex(tracks, toTrackId);
        if (!tidx.ok()) {
            return makeTrackIndexError(tidx, toTrackId, "Target track not found: " + toTrackId);
        }
        if (getBoolOr(tracks[tidx.index], "locked", false)) {
            return makeOpError("conflict", "Target track is locked");
        }
        toTrackId = getStringOr(tracks[tidx.index], "id");
    }

    const bool linked = getBoolOr(op, "linked", true);
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto unitIds = expandMoveUnitIds(clips, selectedIds, linked);
    if (unitIds.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    double minStart = std::numeric_limits<double>::infinity();
    std::vector<Ordered> sources;
    for (const auto& c : clips) {
        if (unitIds.find(getStringOr(c, "id")) != unitIds.end()) {
            if (isClipLocked(doc, c)) {
                return makeOpError("conflict", "Cannot alt-drag locked clip: " + getStringOr(c, "id"));
            }
            sources.push_back(c);
            minStart = std::min(minStart, clipStartMs(c));
        }
    }
    if (sources.empty()) {
        return makeOpError("not_found", "Clip not found: " + primaryId);
    }
    const double appliedDelta = std::max(deltaVal->get<double>(), -minStart);

    // Mint copies left at the ORIGINAL positions; move the ORIGINAL clip IDs to the destination (CPP-113).
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::unordered_map<std::string, std::string> idRemap;
    std::unordered_map<std::string, std::string> linkRemap;
    std::vector<Ordered> copies;
    std::unordered_set<std::string> copyIds;

    for (const auto& src : sources) {
        Ordered copy = src;
        const std::string oldId = getStringOr(src, "id");
        const std::string newId = mint.nextId(oldId);
        if (idExistsInArray(clips, newId) || copyIds.find(newId) != copyIds.end()) {
            return makeOpError("duplicate_id", "Minted clip ID already exists: " + newId);
        }
        idRemap[oldId] = newId;
        copyIds.insert(newId);
        copy["id"] = newId;
        // Copy stays at original position and track.
        copies.push_back(std::move(copy));
    }
    for (auto& c : copies) {
        const std::string pid = getStringOr(c, "parentId");
        if (!pid.empty()) {
            const auto it = idRemap.find(pid);
            if (it != idRemap.end()) {
                c["parentId"] = it->second;
            } else {
                c.erase("parentId");
            }
        }
        const std::string lid = getStringOr(c, "linkId");
        if (!lid.empty()) {
            auto it = linkRemap.find(lid);
            if (it == linkRemap.end()) {
                it = linkRemap.emplace(lid, mint.nextId()).first;
            }
            c["linkId"] = it->second;
        }
    }

    // Move the original clip IDs to the destination.
    Ordered combined = clips;
    for (auto& c : combined) {
        const std::string cid = getStringOr(c, "id");
        if (unitIds.find(cid) == unitIds.end()) {
            continue;
        }
        c["startMs"] = std::max(0.0, clipStartMs(c) + appliedDelta);
        if (cid == primaryId && !toTrackId.empty()) {
            c["trackId"] = toTrackId;
        }
    }
    for (auto& copy : copies) {
        combined.push_back(std::move(copy));
    }

    // Resolve drop against the moved ORIGINAL clip IDs (not the stationary copies).
    Ordered resolvedClips;
    std::string dropErr;
    if (!resolveDropOnClips(doc, combined, unitIds, mode, syncLockOff, mint, resolvedClips, dropErr)) {
        return makeOpError("invalid_argument", dropErr);
    }
    clips = std::move(resolvedClips);
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

// ── 11. Transcription, Subtitles & Transcript Handlers (3) ──────────────────

OpExecResult opApplyTranscription(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* expectedVal = findField(op, "expectedClip");
    const Ordered* wordsVal = findField(op, "words");
    if (rawId.empty() || expectedVal == nullptr || !expectedVal->is_object() ||
        wordsVal == nullptr || !wordsVal->is_array()) {
        return makeOpError("invalid_argument", "assist.applyTranscription requires clipId, expectedClip, and words");
    }
    if (getStringOr(*expectedVal, "id") != rawId || getStringOr(*expectedVal, "currentAssetId").empty()) {
        return makeOpError("invalid_argument", "expectedClip.id must equal clipId and currentAssetId must be non-empty");
    }
    for (const auto& w : *wordsVal) {
        if (!w.is_object() || !hasKey(w, "word") || !w.at("word").is_string() ||
            !hasKey(w, "startMs") || !isNonNegativeNumber(w.at("startMs")) ||
            !hasKey(w, "endMs") || !isNonNegativeNumber(w.at("endMs")) ||
            w.at("endMs").get<double>() < w.at("startMs").get<double>()) {
            return makeOpError("invalid_argument", "Invalid transcription word");
        }
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    Ordered normalizedExpected = *expectedVal;
    normalizedExpected["id"] = getStringOr(clip, "id");
    if (hasKey(normalizedExpected, "trackId") && normalizedExpected.at("trackId").is_string()) {
        if (const Ordered* tracks = findField(doc, "tracks"); tracks != nullptr && tracks->is_array()) {
            const std::vector<std::string> trackIds = collectRowIds(*tracks);
            const std::string rawTid = normalizedExpected.at("trackId").get<std::string>();
            const auto resolvedTid = resolveIdInListStatus(rawTid, trackIds);
            if (resolvedTid.status == IdResolveStatus::Ambiguous) {
                return makeOpError("ambiguous_id", "Ambiguous track ID prefix: " + rawTid);
            }
            if (resolvedTid.status == IdResolveStatus::Ok) {
                normalizedExpected["trackId"] = resolvedTid.id;
            }
        }
    }
    if (!savejson::jsonSemanticEqual(normalizedExpected, clip)) {
        return makeOpError("conflict", "Clip no longer matches expectedClip");
    }

    Ordered caption = (hasKey(clip, "caption") && clip.at("caption").is_object())
                          ? clip.at("caption")
                          : Ordered::object();
    caption["words"] = *wordsVal;
    const Ordered before = clip;
    clip["caption"] = std::move(caption);
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opSetTranscript(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* trVal = findField(op, "transcript");
    if (trVal == nullptr || !trVal->is_array()) {
        return makeOpError("invalid_argument", "setTranscript requires transcript array");
    }
    const Ordered* enabledVal = findField(op, "scriptEnabled");
    if (enabledVal != nullptr && !enabledVal->is_boolean()) {
        return makeOpError("invalid_argument", "setTranscript.scriptEnabled must be boolean");
    }
    bool changed = false;
    if (!hasKey(doc, "transcript") || doc.at("transcript") != *trVal) {
        doc["transcript"] = *trVal;
        changed = true;
    }
    if (enabledVal != nullptr && (!hasKey(doc, "scriptEnabled") || doc.at("scriptEnabled") != *enabledVal)) {
        doc["scriptEnabled"] = *enabledVal;
        changed = true;
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opSetClipCaption(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* capVal = findField(op, "caption");
    if (rawId.empty() || capVal == nullptr || (!capVal->is_null() && !capVal->is_object())) {
        return makeOpError("invalid_argument", "setClipCaption requires clipId and caption (object or null)");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    const Ordered before = clip;
    if (capVal->is_null()) {
        clip.erase("caption");
    } else {
        clip["caption"] = *capVal;
    }
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

// ── 12. Clip CRUD, Speed, Time-Remap, Transform, Crop, Mask & Merge (9) ─────

OpExecResult addOneClipToDoc(Ordered& doc, const Ordered& clipObj, MintContext& mint, std::string_view mapKey) {
    if (!clipObj.is_object()) {
        return makeOpError("invalid_argument", "Clip must be an object");
    }
    const std::string rawTrackId = getStringOr(clipObj, "trackId");
    const Ordered* startVal = findField(clipObj, "startMs");
    const Ordered* durVal = findField(clipObj, "durationMs");
    if (rawTrackId.empty() || startVal == nullptr || !isNonNegativeNumber(*startVal) ||
        durVal == nullptr || !isNonNegativeNumber(*durVal)) {
        return makeOpError("invalid_argument", "Clip requires trackId and non-negative startMs/durationMs");
    }
    // Copy resolved track fields BEFORE calling ensureArrayField(doc, "clips"),
    // which may insert "clips" and reallocate doc's ordered object storage (CPP-2).
    const Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto tidx = findTrackIndex(tracks, rawTrackId);
    if (!tidx.ok()) {
        return makeTrackIndexError(tidx, rawTrackId, "Track not found for clip: " + rawTrackId);
    }
    const std::string resolvedTrackId = getStringOr(tracks[tidx.index], "id");
    const std::string resolvedTrackType = getStringOr(tracks[tidx.index], "type");
    if (getBoolOr(tracks[tidx.index], "locked", false)) {
        return makeOpError("conflict", "Cannot add clip to locked track: " + resolvedTrackId);
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    std::string clipId = getStringOr(clipObj, "id");
    if (clipId.empty()) {
        clipId = mint.nextId(mapKey);
    } else {
        mint.idMap[std::string(mapKey)] = clipId;
    }
    if (idExistsInArray(clips, clipId)) {
        return makeOpError("duplicate_id", "Clip ID already exists: " + clipId);
    }

    std::string mediaType = getStringOr(clipObj, "mediaType");
    if (mediaType.empty()) {
        if (resolvedTrackType == "audio") {
            mediaType = "audio";
        } else if (resolvedTrackType == "midi") {
            mediaType = "midi";
        } else {
            mediaType = "video";
        }
    }
    if (!isValidClipMediaType(mediaType)) {
        return makeOpError("invalid_argument", "Invalid clip mediaType: " + mediaType);
    }
    if (!clipFitsTrack(mediaType, resolvedTrackType)) {
        return makeOpError("invalid_argument", "Clip mediaType does not fit target track");
    }

    Ordered copy = makeCanonicalClip(
        clipId,
        resolvedTrackId,
        getStringOr(clipObj, "name"),
        mediaType,
        startVal->get<double>(),
        durVal->get<double>(),
        getStringOr(clipObj, "sourceType", "generated"),
        getStringOr(clipObj, "status", "draft"));
    for (const auto& [k, v] : clipObj.items()) {
        if (k == "id" || k == "trackId" || k == "name" || k == "mediaType" ||
            k == "startMs" || k == "durationMs" || k == "sourceType" ||
            k == "status" || k == "locked" || k == "versions") {
            copy[k] = (k == "id") ? Ordered(clipId) : ((k == "trackId") ? Ordered(resolvedTrackId) : v);
        } else {
            copy[k] = v;
        }
    }
    copy["id"] = clipId;
    copy["trackId"] = resolvedTrackId;
    copy["mediaType"] = mediaType;

    std::string valErr;
    if (!validateClipRow(copy, valErr)) {
        return makeOpError("invalid_argument", valErr);
    }
    clips.push_back(std::move(copy));
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opAddClip(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const Ordered* clipVal = findField(op, "clip");
    if (clipVal == nullptr) {
        return makeOpError("invalid_argument", "addClip requires clip object");
    }
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    OpExecResult r = addOneClipToDoc(doc, *clipVal, mint, "clip");
    if (!r.ok) {
        return r;
    }
    r.idMap = std::move(mint.idMap);
    return r;
}

OpExecResult opAddClips(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const Ordered* clipsVal = findField(op, "clips");
    if (clipsVal == nullptr || !clipsVal->is_array() || clipsVal->empty()) {
        return makeOpError("invalid_argument", "addClips requires non-empty clips array");
    }
    Ordered working = doc;
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    for (std::size_t i = 0; i < clipsVal->size(); ++i) {
        OpExecResult r = addOneClipToDoc(working, (*clipsVal)[i], mint, "clip." + std::to_string(i));
        if (!r.ok) {
            return r;
        }
    }
    doc = std::move(working);
    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opPatchClip(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* patchVal = findField(op, "patch");
    if (rawId.empty() || patchVal == nullptr || !patchVal->is_object() || patchVal->empty()) {
        return makeOpError("invalid_argument", "patchClip requires clipId and non-empty patch object");
    }
    for (const char* immutable : {"id", "mediaType", "sourceType"}) {
        if (hasKey(*patchVal, immutable)) {
            return makeOpError("invalid_argument", std::string("patchClip cannot change ") + immutable);
        }
    }
    for (const char* mandatory : {"trackId", "name", "startMs", "durationMs", "locked", "status", "versions"}) {
        if (const Ordered* v = findField(*patchVal, mandatory); v != nullptr && v->is_null()) {
            return makeOpError("invalid_argument", std::string("patchClip cannot remove mandatory field: ") + mandatory);
        }
    }

    std::optional<std::string> resolvedPatchTrackId;
    std::string resolvedPatchTrackType;
    if (const Ordered* tv = findField(*patchVal, "trackId")) {
        if (!isNonEmptyString(*tv)) {
            return makeOpError("invalid_argument", "patchClip.trackId must be a non-empty string");
        }
        const Ordered& tracks = ensureArrayField(doc, "tracks");
        const auto tidx = findTrackIndex(tracks, tv->get<std::string>());
        if (!tidx.ok()) {
            return makeTrackIndexError(tidx, tv->get<std::string>(), "Track not found: " + tv->get<std::string>());
        }
        if (getBoolOr(tracks[tidx.index], "locked", false)) {
            return makeOpError("conflict", "Target track is locked");
        }
        resolvedPatchTrackId = getStringOr(tracks[tidx.index], "id");
        resolvedPatchTrackType = getStringOr(tracks[tidx.index], "type");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    const Ordered before = clips[idx.index];
    if (isClipLocked(doc, before)) {
        return makeOpError("conflict", "Clip is locked");
    }
    Ordered staged = before;
    for (const auto& [k, v] : patchVal->items()) {
        if (v.is_null()) {
            staged.erase(k);
        } else if (k == "trackId" && resolvedPatchTrackId.has_value()) {
            staged[k] = *resolvedPatchTrackId;
        } else {
            staged[k] = v;
        }
    }
    if (resolvedPatchTrackId.has_value() && !clipFitsTrack(getStringOr(staged, "mediaType"), resolvedPatchTrackType)) {
        return makeOpError("invalid_argument", "Clip mediaType does not fit target track");
    }
    std::string valErr;
    if (!validateClipRow(staged, valErr)) {
        return makeOpError("invalid_argument", valErr);
    }
    const bool changed = (staged != before);
    if (changed) {
        clips[idx.index] = std::move(staged);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opMergeClipsAt(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* timeVal = findField(op, "timeMs");
    if (timeVal == nullptr || !isNonNegativeNumber(*timeVal)) {
        return makeOpError("invalid_argument", "mergeClipsAt requires non-negative timeMs");
    }
    const double timeMs = timeVal->get<double>();
    const double bpm = docBpm(doc);
    Ordered& clips = ensureArrayField(doc, "clips");

    std::unordered_set<std::size_t> toRemove;
    Ordered working = clips;
    bool changed = false;

    for (std::size_t i = 0; i < working.size(); ++i) {
        if (toRemove.find(i) != toRemove.end() || isGroupClip(working[i]) || isClipLocked(doc, working[i])) {
            continue;
        }
        if (std::abs(clipEndMs(working[i]) - timeMs) > kTouchMs) {
            continue;
        }
        for (std::size_t j = 0; j < working.size(); ++j) {
            if (i == j || toRemove.find(j) != toRemove.end() ||
                isGroupClip(working[j]) || isClipLocked(doc, working[j])) {
                continue;
            }
            Ordered& left = working[i];
            const Ordered& right = working[j];
            const std::string mt = getStringOr(left, "mediaType");
            if (getStringOr(left, "trackId") != getStringOr(right, "trackId") ||
                std::abs(clipStartMs(right) - timeMs) > kTouchMs ||
                mt != getStringOr(right, "mediaType") ||
                getStringOr(left, "currentAssetId") != getStringOr(right, "currentAssetId")) {
                continue;
            }
            // Reject incompatible remap, loop, pattern, speed, or non-contiguous source windows (CPP-31).
            if (hasNonConstantTimeRemap(left) || hasNonConstantTimeRemap(right) ||
                isHoldRemap(left) || isHoldRemap(right) ||
                activeLoopMs(left).has_value() || activeLoopMs(right).has_value() ||
                hasKey(left, "pattern") || hasKey(right, "pattern")) {
                continue;
            }
            const double leftRate = sourceRate(left);
            const double rightRate = sourceRate(right);
            if (std::abs(leftRate - rightRate) > 1e-6 ||
                getBoolOr(left, "speedBaked", false) != getBoolOr(right, "speedBaked", false)) {
                continue;
            }
            const double leftDur = clipDurationMs(left);
            const double rightDur = clipDurationMs(right);
            const double leftIn = getDoubleOr(left, "inPointMs", 0.0);
            const double leftOut = hasKey(left, "outPointMs") ? getDoubleOr(left, "outPointMs", 0.0) : leftIn + leftDur * leftRate;
            const double rightIn = getDoubleOr(right, "inPointMs", 0.0);
            const double rightOut = hasKey(right, "outPointMs") ? getDoubleOr(right, "outPointMs", 0.0) : rightIn + rightDur * rightRate;
            if (!isNoSourceClock(mt) && mt != "midi" && std::abs(leftOut - rightIn) > kTouchMs) {
                continue;
            }

            const double totalDur = leftDur + rightDur;
            left["durationMs"] = totalDur;
            if (hasKey(left, "outPointMs") || hasKey(right, "outPointMs")) {
                left["outPointMs"] = (mt == "midi") ? (leftIn + totalDur * leftRate) : rightOut;
            }

            // Transfer right-edge fades from right clip.
            if (const Ordered* fo = findField(right, "fadeOutMs")) {
                left["fadeOutMs"] = *fo;
            } else {
                left.erase("fadeOutMs");
            }
            if (const Ordered* fos = findField(right, "fadeOutShape")) {
                left["fadeOutShape"] = *fos;
            } else {
                left.erase("fadeOutShape");
            }

            // Merge caption words (right words shifted by +leftDur).
            const Ordered* leftCap = findField(left, "caption");
            const Ordered* rightCap = findField(right, "caption");
            if ((leftCap != nullptr && leftCap->is_object()) || (rightCap != nullptr && rightCap->is_object())) {
                Ordered mergedCap = (leftCap != nullptr && leftCap->is_object()) ? *leftCap : *rightCap;
                Ordered mergedWords = Ordered::array();
                if (leftCap != nullptr && hasKey(*leftCap, "words") && leftCap->at("words").is_array()) {
                    for (const auto& w : leftCap->at("words")) {
                        mergedWords.push_back(w);
                    }
                }
                if (rightCap != nullptr && hasKey(*rightCap, "words") && rightCap->at("words").is_array()) {
                    for (const auto& w : rightCap->at("words")) {
                        if (!w.is_object()) {
                            continue;
                        }
                        Ordered rw = w;
                        rw["startMs"] = getDoubleOr(w, "startMs", 0.0) + leftDur;
                        rw["endMs"] = getDoubleOr(w, "endMs", 0.0) + leftDur;
                        mergedWords.push_back(std::move(rw));
                    }
                }
                mergedCap["words"] = std::move(mergedWords);
                left["caption"] = std::move(mergedCap);
            }

            // Merge paramCurves.
            const Ordered* leftPc = findField(left, "paramCurves");
            const Ordered* rightPc = findField(right, "paramCurves");
            if ((leftPc != nullptr && leftPc->is_array()) || (rightPc != nullptr && rightPc->is_array())) {
                Ordered joined = joinCurvesArr(leftPc, rightPc, leftDur, rightDur);
                if (!joined.empty()) {
                    left["paramCurves"] = std::move(joined);
                }
            }

            // Merge animations (keep left, add right 'out' & offset 'emphasis', join keyframe animation).
            const Ordered* leftAnims = findField(left, "animations");
            const Ordered* rightAnims = findField(right, "animations");
            if ((leftAnims != nullptr && leftAnims->is_array()) || (rightAnims != nullptr && rightAnims->is_array())) {
                Ordered mergedAnims = Ordered::array();
                std::optional<std::size_t> leftKfIdx;
                if (leftAnims != nullptr && leftAnims->is_array()) {
                    for (const auto& a : *leftAnims) {
                        if (isKeyframeAnimationObj(a)) {
                            leftKfIdx = mergedAnims.size();
                        }
                        mergedAnims.push_back(a);
                    }
                }
                if (rightAnims != nullptr && rightAnims->is_array()) {
                    for (const auto& a : *rightAnims) {
                        if (!a.is_object()) {
                            continue;
                        }
                        if (isKeyframeAnimationObj(a)) {
                            const Ordered* rCurves = (hasKey(a, "custom") && a.at("custom").is_object())
                                                         ? findField(a.at("custom"), "curves")
                                                         : nullptr;
                            if (leftKfIdx.has_value()) {
                                const Ordered* lCurves = (hasKey(mergedAnims[*leftKfIdx], "custom") &&
                                                          mergedAnims[*leftKfIdx].at("custom").is_object())
                                                             ? findField(mergedAnims[*leftKfIdx].at("custom"), "curves")
                                                             : nullptr;
                                mergedAnims[*leftKfIdx]["durationMs"] = totalDur;
                                mergedAnims[*leftKfIdx]["custom"]["curves"] = joinCurvesArr(lCurves, rCurves, leftDur, rightDur);
                            } else {
                                Ordered na = a;
                                na["durationMs"] = totalDur;
                                if (rCurves != nullptr) {
                                    na["custom"]["curves"] = joinCurvesArr(nullptr, rCurves, leftDur, rightDur);
                                }
                                leftKfIdx = mergedAnims.size();
                                mergedAnims.push_back(std::move(na));
                            }
                        } else if (getStringOr(a, "role") == "out") {
                            mergedAnims.push_back(a);
                        } else if (getStringOr(a, "role") == "emphasis") {
                            Ordered ea = a;
                            ea["delayMs"] = std::max(0.0, getDoubleOr(a, "delayMs", 0.0)) + leftDur;
                            mergedAnims.push_back(std::move(ea));
                        }
                    }
                }
                left["animations"] = std::move(mergedAnims);
            }

            // Merge MIDI notes (offset right notes by cut tick).
            if (mt == "midi") {
                const auto offsetTick = static_cast<std::int64_t>(std::llround(msToTicks(leftDur, bpm)));
                if (hasKey(left, "notes") || hasKey(right, "notes")) {
                    Ordered mergedNotes = Ordered::array();
                    if (hasKey(left, "notes") && left.at("notes").is_array()) {
                        for (const auto& n : left.at("notes")) {
                            mergedNotes.push_back(n);
                        }
                    }
                    if (hasKey(right, "notes") && right.at("notes").is_array()) {
                        for (const auto& n : right.at("notes")) {
                            if (!n.is_object()) {
                                continue;
                            }
                            Ordered rn = n;
                            rn["startTick"] = noteStartTickOf(n) + offsetTick;
                            mergedNotes.push_back(std::move(rn));
                        }
                    }
                    sortMidiNotes(mergedNotes);
                    left["notes"] = std::move(mergedNotes);
                }
            }

            toRemove.insert(j);
            changed = true;
            break;
        }
    }

    if (!changed) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    Ordered next = Ordered::array();
    for (std::size_t i = 0; i < working.size(); ++i) {
        if (toRemove.find(i) == toRemove.end()) {
            next.push_back(std::move(working[i]));
        }
    }
    cleanupOrphanLinks(next);
    clips = std::move(next);
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opSetClipSpeed(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* speedVal = findField(op, "speedMultiplier");
    if (rawId.empty() || speedVal == nullptr || !isPositiveNumber(*speedVal)) {
        return makeOpError("invalid_argument", "setClipSpeed requires clipId and positive speedMultiplier");
    }
    std::unordered_set<std::string> syncLockOff;
    std::string trErrCode;
    std::string trErrMsg;
    if (!resolveOptionalTrackIdSet(doc, op, "syncLockOffTrackIds", syncLockOff, trErrCode, trErrMsg)) {
        return makeOpError(std::move(trErrCode), std::move(trErrMsg));
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }

    const double newSpeed = speedVal->get<double>();
    const bool linked = getBoolOr(op, "linked", true);
    const bool ripple = getBoolOr(op, "ripple", false);
    const auto memberIds = expandMoveUnitIds(clips, {getStringOr(clips[idx.index], "id")}, linked);

    for (const auto& c : clips) {
        if (memberIds.find(getStringOr(c, "id")) != memberIds.end()) {
            if (isGroupClip(c) || hasNonConstantTimeRemap(c) || isClipLocked(doc, c)) {
                return makeOpError("conflict", "Cannot change speed on group, locked, or time-remapped clip");
            }
        }
    }

    double overflowMs = 0.0;
    if (!ripple) {
        for (const auto& m : clips) {
            if (memberIds.find(getStringOr(m, "id")) == memberIds.end()) {
                continue;
            }
            const double oldRate = sourceRate(m);
            const double targetMs = (clipDurationMs(m) * oldRate) / newSpeed;
            double nextStart = std::numeric_limits<double>::infinity();
            for (const auto& other : clips) {
                if (getStringOr(other, "trackId") == getStringOr(m, "trackId") &&
                    memberIds.find(getStringOr(other, "id")) == memberIds.end() &&
                    clipStartMs(other) > clipStartMs(m)) {
                    nextStart = std::min(nextStart, clipStartMs(other));
                }
            }
            const double allowed = std::max(clipDurationMs(m), nextStart - clipStartMs(m));
            overflowMs = std::max(overflowMs, targetMs - allowed);
        }
    }

    const double primaryOldEnd = clipEndMs(clips[idx.index]);
    double primaryDelta = 0.0;
    std::unordered_set<std::string> affectedTracks;

    Ordered working = clips;
    for (std::size_t i = 0; i < working.size(); ++i) {
        Ordered& m = working[i];
        const std::string cid = getStringOr(m, "id");
        if (memberIds.find(cid) == memberIds.end()) {
            continue;
        }
        const double oldRate = sourceRate(m);
        const double oldDur = clipDurationMs(m);
        const double targetMs = (oldDur * oldRate) / newSpeed;
        const double nextDur = std::max(1.0, targetMs - overflowMs);
        if (!std::isfinite(targetMs) || !std::isfinite(nextDur) || !std::isfinite(oldRate / newSpeed)) {
            return makeOpError("invalid_argument", "setClipSpeed computed non-finite duration");
        }
        m["speedMultiplier"] = newSpeed;
        m["durationMs"] = nextDur;
        if (getBoolOr(m, "speedBaked", false)) {
            m["speedBaked"] = false;
        }
        if (hasKey(m, "loopLengthMs") && isPositiveNumber(m.at("loopLengthMs"))) {
            const double nextLoop = (m.at("loopLengthMs").get<double>() * oldRate) / newSpeed;
            if (!std::isfinite(nextLoop)) {
                return makeOpError("invalid_argument", "setClipSpeed computed non-finite loopLengthMs");
            }
            m["loopLengthMs"] = nextLoop;
            if (!activeLoopMs(m).has_value()) {
                m.erase("loopLengthMs");
            }
        }
        if (overflowMs > 0.0 && hasKey(m, "outPointMs") && !activeLoopMs(m).has_value()) {
            const double nextOut = getDoubleOr(m, "inPointMs", 0.0) + nextDur * newSpeed;
            if (!std::isfinite(nextOut)) {
                return makeOpError("invalid_argument", "setClipSpeed computed non-finite outPointMs");
            }
            m["outPointMs"] = nextOut;
        }
        retimeCaptionInPlace(m, 0.0, oldRate / newSpeed);
        affectedTracks.insert(getStringOr(m, "trackId"));
        if (i == idx.index) {
            primaryDelta = nextDur - oldDur;
        }
    }

    if (ripple && primaryDelta != 0.0) {
        const auto lockedTracks = lockedTrackIdSet(doc);
        for (auto& c : working) {
            const std::string cid = getStringOr(c, "id");
            if (memberIds.find(cid) != memberIds.end()) {
                continue;
            }
            const std::string tid = getStringOr(c, "trackId");
            if (lockedTracks.find(tid) != lockedTracks.end() || getBoolOr(c, "locked", false)) {
                continue;
            }
            const bool synced = affectedTracks.find(tid) != affectedTracks.end() ||
                                syncLockOff.find(tid) == syncLockOff.end();
            if (synced && clipStartMs(c) >= primaryOldEnd - kTouchMs) {
                const double nextStart = std::max(0.0, clipStartMs(c) + primaryDelta);
                if (!std::isfinite(nextStart)) {
                    return makeOpError("invalid_argument", "setClipSpeed ripple produced non-finite startMs");
                }
                c["startMs"] = nextStart;
            }
        }
    }

    const bool changed = (working != clips);
    if (changed) {
        clips = std::move(working);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opSetClipOptionalObjectField(
    Ordered& doc,
    const Ordered& op,
    std::string_view opField,
    std::string_view clipField) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* val = findField(op, opField);
    if (rawId.empty() || val == nullptr || (!val->is_null() && !val->is_object())) {
        return makeOpError("invalid_argument", std::string("Requires clipId and ") + std::string(opField) + " (object or null)");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const Ordered before = clip;
    if (val->is_null()) {
        clip.erase(std::string(clipField));
    } else {
        clip[std::string(clipField)] = *val;
    }
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opSetClipTimeRemap(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    return opSetClipOptionalObjectField(doc, op, "timeRemap", "timeRemap");
}

OpExecResult opSetClipTransform(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    return opSetClipOptionalObjectField(doc, op, "transform", "transform");
}

OpExecResult opSetClipCrop(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    return opSetClipOptionalObjectField(doc, op, "crop", "crop");
}

OpExecResult opSetClipMask(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    return opSetClipOptionalObjectField(doc, op, "mask", "mask");
}

// ── 13. Audio, Mixer, Music, Tempo, Step-Patterns & Chords (10) ─────────────

OpExecResult opSetClipsGain(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::vector<std::string> clipIds;
    const Ordered* dbVal = findField(op, "db");
    const std::string mode = getStringOr(op, "mode");
    if (!hasKey(op, "clipIds") || !readUniqueStringArray(op.at("clipIds"), clipIds, false) ||
        dbVal == nullptr || !isFiniteNumber(*dbVal) ||
        (mode != "set" && mode != "adjust")) {
        return makeOpError("invalid_argument", "setClipsGain requires clipIds, finite db, and mode ('set'|'adjust')");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const double db = dbVal->get<double>();
    bool changed = false;

    for (const auto& rid : clipIds) {
        const auto idx = findClipIndex(clips, rid);
        if (!idx.ok()) {
            return makeClipIndexError(idx, rid, "Clip not found: " + rid);
        }
        Ordered& clip = clips[idx.index];
        if (isClipLocked(doc, clip)) {
            continue;
        }
        const double cur = getDoubleOr(clip, "volumeDb", 0.0);
        const double next = std::clamp((mode == "set") ? db : (cur + db), -120.0, 24.0);
        if (!hasKey(clip, "volumeDb") || std::abs(cur - next) > 1e-12) {
            clip["volumeDb"] = next;
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opSetTrackMixer(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "trackId");
    const Ordered* volVal = findField(op, "volumeDb");
    const Ordered* panVal = findField(op, "pan");
    if (rawId.empty() || (volVal == nullptr && panVal == nullptr) ||
        (volVal != nullptr && !isFiniteNumber(*volVal)) ||
        (panVal != nullptr && !isFiniteNumber(*panVal))) {
        return makeOpError("invalid_argument", "setTrackMixer requires trackId and finite volumeDb and/or pan");
    }
    if (volVal != nullptr) {
        const double v = volVal->get<double>();
        if (v < -120.0 || v > 24.0) {
            return makeOpError("invalid_argument", "setTrackMixer.volumeDb must be within [-120, 24]");
        }
    }
    if (panVal != nullptr) {
        const double p = panVal->get<double>();
        if (p < -1.0 || p > 1.0) {
            return makeOpError("invalid_argument", "setTrackMixer.pan must be within [-1, 1]");
        }
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }
    Ordered& track = tracks[idx.index];
    const Ordered before = track;
    if (volVal != nullptr) {
        track["volumeDb"] = volVal->get<double>();
    }
    if (panVal != nullptr) {
        track["pan"] = panVal->get<double>();
    }
    return OpExecResult{true, track != before, {}, {}, Ordered::object()};
}

OpExecResult opSetTrackEffects(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "trackId");
    const Ordered* effectsVal = findField(op, "effects");
    if (rawId.empty() || effectsVal == nullptr || !effectsVal->is_array()) {
        return makeOpError("invalid_argument", "setTrackEffects requires trackId and effects array");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }
    Ordered& track = tracks[idx.index];
    if (hasKey(track, "effects") && track.at("effects") == *effectsVal) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    track["effects"] = *effectsVal;
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opSetTrackInstrument(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "trackId");
    const Ordered* instVal = findField(op, "instrument");
    if (rawId.empty() || instVal == nullptr || !instVal->is_object()) {
        return makeOpError("invalid_argument", "setTrackInstrument requires trackId and instrument object");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }
    Ordered& track = tracks[idx.index];
    if (hasKey(track, "instrument") && track.at("instrument") == *instVal) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    track["instrument"] = *instVal;
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opSetTrackChords(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "trackId");
    const Ordered* chordsVal = findField(op, "chords");
    if (rawId.empty() || chordsVal == nullptr || !chordsVal->is_array()) {
        return makeOpError("invalid_argument", "setTrackChords requires trackId and chords array");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.ok()) {
        return makeTrackIndexError(idx, rawId, "Track not found: " + rawId);
    }
    std::vector<Ordered> sorted(chordsVal->begin(), chordsVal->end());
    std::stable_sort(sorted.begin(), sorted.end(), [](const Ordered& a, const Ordered& b) {
        return getDoubleOr(a, "startTick", 0.0) < getDoubleOr(b, "startTick", 0.0);
    });
    Ordered nextChords = Ordered::array();
    for (auto& ch : sorted) {
        nextChords.push_back(std::move(ch));
    }
    Ordered& track = tracks[idx.index];
    if (hasKey(track, "chords") && track.at("chords") == nextChords) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    track["chords"] = std::move(nextChords);
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opSetTrackFolders(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* foldersVal = findField(op, "trackFolders");
    if (foldersVal == nullptr || !foldersVal->is_array()) {
        return makeOpError("invalid_argument", "setTrackFolders requires trackFolders array");
    }
    if (hasKey(doc, "trackFolders") && doc.at("trackFolders") == *foldersVal) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    doc["trackFolders"] = *foldersVal;
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opSetClipStepPattern(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* patVal = findField(op, "stepPattern");
    if (rawId.empty() || patVal == nullptr || (!patVal->is_null() && !patVal->is_object())) {
        return makeOpError("invalid_argument", "setClipStepPattern requires clipId and stepPattern (object or null)");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.ok()) {
        return makeClipIndexError(idx, rawId, "Clip not found: " + rawId);
    }
    Ordered& clip = clips[idx.index];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const Ordered before = clip;
    if (patVal->is_null()) {
        clip.erase("pattern");
    } else {
        clip.erase("notes");
        clip["pattern"] = *patVal;
    }
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opSetMasterChannel(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* masterVal = findField(op, "master");
    if (masterVal == nullptr || (!masterVal->is_null() && !masterVal->is_object())) {
        return makeOpError("invalid_argument", "setMasterChannel requires master (object or null)");
    }
    const Ordered before = doc;
    if (masterVal->is_null()) {
        doc.erase("master");
    } else {
        doc["master"] = *masterVal;
    }
    return OpExecResult{true, doc != before, {}, {}, Ordered::object()};
}

OpExecResult opSetTempo(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* tempoVal = findField(op, "tempo");
    if (tempoVal == nullptr || !tempoVal->is_object()) {
        return makeOpError("invalid_argument", "setTempo requires tempo object");
    }
    const Ordered* bpmVal = findField(*tempoVal, "bpm");
    const Ordered* offVal = findField(*tempoVal, "offsetMs");
    if (bpmVal == nullptr || !isPositiveNumber(*bpmVal) ||
        offVal == nullptr || !isNonNegativeNumber(*offVal)) {
        return makeOpError("invalid_argument", "setTempo requires positive bpm and non-negative offsetMs");
    }

    const double oldBpm = docBpm(doc);
    const double oldOffset = (hasKey(doc, "tempo") && doc.at("tempo").is_object())
                                 ? getDoubleOr(doc.at("tempo"), "offsetMs", 0.0)
                                 : 0.0;
    const double newBpm = bpmVal->get<double>();
    const double newOffset = offVal->get<double>();
    const bool rescaleMidi = getBoolOr(op, "rescaleMidi", true);

    const Ordered before = doc;
    doc["tempo"] = *tempoVal;

    if (rescaleMidi && (oldBpm != newBpm || oldOffset != newOffset)) {
        const double scale = oldBpm / newBpm;
        Ordered& clips = ensureArrayField(doc, "clips");
        for (auto& c : clips) {
            if (getStringOr(c, "mediaType") != "midi") {
                continue;
            }
            const double rel = clipStartMs(c) - oldOffset;
            c["startMs"] = std::max(0.0, newOffset + rel * scale);
            c["durationMs"] = std::max(1.0, clipDurationMs(c) * scale);
        }
    }
    return OpExecResult{true, doc != before, {}, {}, Ordered::object()};
}

OpExecResult opSetMusic(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* musicVal = findField(op, "music");
    if (musicVal == nullptr || (!musicVal->is_null() && !musicVal->is_object())) {
        return makeOpError("invalid_argument", "setMusic requires music (object or null)");
    }
    const Ordered before = doc;
    if (musicVal->is_null()) {
        doc.erase("music");
    } else {
        doc["music"] = *musicVal;
    }
    return OpExecResult{true, doc != before, {}, {}, Ordered::object()};
}

// ── 14. Metadata & Escape-Hatch Handlers (2) ────────────────────────────────

OpExecResult opSetTimelineMeta(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered before = doc;

    if (const Ordered* v = findField(op, "name")) {
        if (!v->is_string()) {
            return makeOpError("invalid_argument", "setTimelineMeta.name must be string");
        }
        doc["name"] = *v;
    }
    if (const Ordered* v = findField(op, "fps")) {
        if (!isPositiveNumber(*v)) {
            return makeOpError("invalid_argument", "setTimelineMeta.fps must be positive");
        }
        doc["fps"] = *v;
    }
    if (const Ordered* v = findField(op, "width")) {
        std::int64_t iv = 0;
        if (!isSignedInt(*v, iv) || iv <= 0) {
            return makeOpError("invalid_argument", "setTimelineMeta.width must be positive integer");
        }
        doc["width"] = iv;
    }
    if (const Ordered* v = findField(op, "height")) {
        std::int64_t iv = 0;
        if (!isSignedInt(*v, iv) || iv <= 0) {
            return makeOpError("invalid_argument", "setTimelineMeta.height must be positive integer");
        }
        doc["height"] = iv;
    }
    if (const Ordered* v = findField(op, "durationMs")) {
        if (!isNonNegativeNumber(*v)) {
            return makeOpError("invalid_argument", "setTimelineMeta.durationMs must be non-negative");
        }
        doc["durationMs"] = *v;
    }
    if (const Ordered* v = findField(op, "dropFrame")) {
        if (!v->is_boolean()) {
            return makeOpError("invalid_argument", "setTimelineMeta.dropFrame must be boolean");
        }
        doc["dropFrame"] = *v;
    }
    if (const Ordered* v = findField(op, "scriptEnabled")) {
        if (!v->is_boolean()) {
            return makeOpError("invalid_argument", "setTimelineMeta.scriptEnabled must be boolean");
        }
        doc["scriptEnabled"] = *v;
    }
    if (const Ordered* v = findField(op, "workingColorSpaceVersion")) {
        std::int64_t iv = 0;
        if (!isSignedInt(*v, iv) || iv <= 0) {
            return makeOpError("invalid_argument", "setTimelineMeta.workingColorSpaceVersion must be positive integer");
        }
        doc["workingColorSpaceVersion"] = iv;
    }
    if (const Ordered* v = findField(op, "templateId")) {
        if (v->is_null()) {
            doc.erase("templateId");
        } else if (v->is_string()) {
            doc["templateId"] = *v;
        } else {
            return makeOpError("invalid_argument", "setTimelineMeta.templateId must be string or null");
        }
    }
    if (const Ordered* v = findField(op, "setup")) {
        if (v->is_null()) {
            doc.erase("setup");
        } else if (v->is_object()) {
            doc["setup"] = *v;
        } else {
            return makeOpError("invalid_argument", "setTimelineMeta.setup must be object or null");
        }
    }
    if (const Ordered* v = findField(op, "camera2d")) {
        if (v->is_null()) {
            doc.erase("camera2d");
        } else if (v->is_object()) {
            doc["camera2d"] = *v;
        } else {
            return makeOpError("invalid_argument", "setTimelineMeta.camera2d must be object or null");
        }
    }

    return OpExecResult{true, doc != before, {}, {}, Ordered::object()};
}

OpExecResult opReplaceTimeline(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* newDoc = findField(op, "document");
    if (newDoc == nullptr || !newDoc->is_object()) {
        return makeOpError("invalid_argument", "replaceTimeline requires document object");
    }
    if (const Ordered* t = findField(*newDoc, "tracks"); t != nullptr && !hasUniqueRowIds(*t)) {
        return makeOpError("invalid_argument", "replaceTimeline.document.tracks must have unique IDs");
    }
    if (const Ordered* c = findField(*newDoc, "clips"); c != nullptr && !hasUniqueRowIds(*c)) {
        return makeOpError("invalid_argument", "replaceTimeline.document.clips must have unique IDs");
    }
    if (const Ordered* m = findField(*newDoc, "markers"); m != nullptr && !hasUniqueRowIds(*m)) {
        return makeOpError("invalid_argument", "replaceTimeline.document.markers must have unique IDs");
    }

    Ordered replacement = *newDoc;
    if (const Ordered* nameVal = findField(op, "name")) {
        if (!nameVal->is_string()) {
            return makeOpError("invalid_argument", "replaceTimeline.name must be string");
        }
        replacement["name"] = *nameVal;
    }

    const bool changed = (replacement != doc);
    if (changed) {
        doc = std::move(replacement);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

// ── Immutable Compile-Time CommandRegistry Table (90 canonical ops) ─────────

constexpr std::array<CommandSpec, 90> kDefaultCommands{{
    // 1. Clip timing, trim, split, ripple, slide, slip, drop & range (13)
    {"moveClips", MutationDomain::Clips, &opMoveClips},
    {"trimClip", MutationDomain::Clips, &opTrimClip},
    {"rippleTrimClip", MutationDomain::Clips, &opRippleTrimClip},
    {"splitClips", MutationDomain::Clips, &opSplitClips},
    {"deleteClips", MutationDomain::Clips, &opDeleteClips},
    {"rippleDeleteClips", MutationDomain::Clips, &opRippleDeleteClips},
    {"resolveDropAction", MutationDomain::Clips, &opResolveDropAction},
    {"rollClipEdge", MutationDomain::Clips, &opRollClipEdge},
    {"rateStretchClip", MutationDomain::Clips, &opRateStretchClip},
    {"slideClip", MutationDomain::Clips, &opSlideClip},
    {"slipClip", MutationDomain::Clips, &opSlipClip},
    {"closeGapAt", MutationDomain::Clips, &opCloseGapAt},
    {"removeRange", MutationDomain::Clips, &opRemoveRange},
    // 2. Groups & linked clips (4)
    {"groupClips", MutationDomain::Clips, &opGroupClips},
    {"ungroupClips", MutationDomain::Clips, &opUngroupClips},
    {"linkClips", MutationDomain::Clips, &opLinkClips},
    {"unlinkClips", MutationDomain::Clips, &opUnlinkClips},
    // 3. Tracks (6)
    {"createTrack", MutationDomain::Tracks, &opCreateTrack},
    {"setTrack", MutationDomain::Tracks, &opSetTrack},
    {"duplicateTrack", MutationDomain::Global, &opDuplicateTrack},
    {"removeTrack", MutationDomain::Global, &opRemoveTrack},
    {"addTextOnTop", MutationDomain::Global, &opAddTextOnTop},
    {"reorderTracks", MutationDomain::Tracks, &opReorderTracks},
    // 4. Transitions, fades & crossfades (6)
    {"setClipTransition", MutationDomain::Clips, &opSetClipTransition},
    {"setTransitionDuration", MutationDomain::Clips, &opSetTransitionDuration},
    {"removeTransition", MutationDomain::Clips, &opRemoveTransition},
    {"applyFades", MutationDomain::Clips, &opApplyFades},
    {"clearFades", MutationDomain::Clips, &opClearFades},
    {"applyAudioCrossfades", MutationDomain::Clips, &opApplyAudioCrossfades},
    // 5. Frame hold (3)
    {"frameHold.add", MutationDomain::Clips, &opFrameHoldAdd},
    {"frameHold.insertSegment", MutationDomain::Clips, &opFrameHoldInsertSegment},
    {"frameHold.options", MutationDomain::Clips, &opFrameHoldOptions},
    // 6. Markers (3) — disjoint domain
    {"markers.add", MutationDomain::Markers, &opMarkersAdd},
    {"markers.update", MutationDomain::Markers, &opMarkersUpdate},
    {"markers.remove", MutationDomain::Markers, &opMarkersRemove},
    // 7. Track automation (3)
    {"setTrackAutomationMode", MutationDomain::Tracks, &opSetTrackAutomationMode},
    {"writeTrackAutomationPass", MutationDomain::Tracks, &opWriteTrackAutomationPass},
    {"setTrackAutomation", MutationDomain::Tracks, &opSetTrackAutomation},
    // 8. Keyframes (13)
    {"keyframes.input", MutationDomain::Clips, &opKeyframesInput},
    {"keyframes.field", MutationDomain::Clips, &opKeyframesField},
    {"keyframes.stopwatch", MutationDomain::Clips, &opKeyframesStopwatch},
    {"keyframes.toggle", MutationDomain::Clips, &opKeyframesToggle},
    {"keyframes.delete", MutationDomain::Clips, &opKeyframesDelete},
    {"keyframes.key", MutationDomain::Clips, &opKeyframesKey},
    {"keyframes.move", MutationDomain::Clips, &opKeyframesMove},
    {"keyframes.easing", MutationDomain::Clips, &opKeyframesEasing},
    {"keyframes.animations", MutationDomain::Clips, &opKeyframesAnimations},
    {"keyframes.moveMany", MutationDomain::Clips, &opKeyframesMoveMany},
    {"keyframes.easingMany", MutationDomain::Clips, &opKeyframesEasingMany},
    {"keyframes.deleteMany", MutationDomain::Clips, &opKeyframesDeleteMany},
    {"keyframes.bypass", MutationDomain::Clips, &opKeyframesBypass},
    // 9. MIDI (9)
    {"midi.setNotes", MutationDomain::Clips, &opMidiSetNotes},
    {"midi.setControllers", MutationDomain::Clips, &opMidiSetControllers},
    {"midi.setEvents", MutationDomain::Clips, &opMidiSetEvents},
    {"midi.moveNotes", MutationDomain::Clips, &opMidiMoveNotes},
    {"midi.resizeNotes", MutationDomain::Clips, &opMidiResizeNotes},
    {"midi.setNoteVelocities", MutationDomain::Clips, &opMidiSetNoteVelocities},
    {"midi.addNotes", MutationDomain::Clips, &opMidiAddNotes},
    {"midi.removeNotes", MutationDomain::Clips, &opMidiRemoveNotes},
    {"midi.patchNotes", MutationDomain::Clips, &opMidiPatchNotes},
    // 10. Clipboard (6)
    {"paste", MutationDomain::Clips, &opPaste},
    {"pasteInsert", MutationDomain::Clips, &opPasteInsert},
    {"pasteAttributes", MutationDomain::Clips, &opPasteAttributes},
    {"duplicate", MutationDomain::Clips, &opDuplicate},
    {"duplicateWithGap", MutationDomain::Clips, &opDuplicateWithGap},
    {"altDragCopy", MutationDomain::Clips, &opAltDragCopy},
    // 11. Transcription, subtitles & transcript (3)
    {"assist.applyTranscription", MutationDomain::Clips, &opApplyTranscription},
    {"setTranscript", MutationDomain::Meta, &opSetTranscript},
    {"setClipCaption", MutationDomain::Clips, &opSetClipCaption},
    // 12. Clip CRUD, speed, time-remap, transform, crop, mask & merge (9)
    {"addClip", MutationDomain::Clips, &opAddClip},
    {"addClips", MutationDomain::Clips, &opAddClips},
    {"patchClip", MutationDomain::Clips, &opPatchClip},
    {"mergeClipsAt", MutationDomain::Clips, &opMergeClipsAt},
    {"setClipSpeed", MutationDomain::Clips, &opSetClipSpeed},
    {"setClipTimeRemap", MutationDomain::Clips, &opSetClipTimeRemap},
    {"setClipTransform", MutationDomain::Clips, &opSetClipTransform},
    {"setClipCrop", MutationDomain::Clips, &opSetClipCrop},
    {"setClipMask", MutationDomain::Clips, &opSetClipMask},
    // 13. Audio, mixer, music, tempo, step-patterns & chords (10)
    {"setClipsGain", MutationDomain::Clips, &opSetClipsGain},
    {"setTrackMixer", MutationDomain::Tracks, &opSetTrackMixer},
    {"setTrackEffects", MutationDomain::Tracks, &opSetTrackEffects},
    {"setTrackInstrument", MutationDomain::Tracks, &opSetTrackInstrument},
    {"setTrackChords", MutationDomain::Tracks, &opSetTrackChords},
    {"setTrackFolders", MutationDomain::Tracks, &opSetTrackFolders},
    {"setClipStepPattern", MutationDomain::Clips, &opSetClipStepPattern},
    {"setMasterChannel", MutationDomain::Meta, &opSetMasterChannel},
    {"setTempo", MutationDomain::Global, &opSetTempo},
    {"setMusic", MutationDomain::Meta, &opSetMusic},
    // 14. Metadata & escape-hatch (2)
    {"setTimelineMeta", MutationDomain::Meta, &opSetTimelineMeta},
    {"replaceTimeline", MutationDomain::Global, &opReplaceTimeline},
}};

const CommandRegistry kDefaultRegistry(CommandRegistry::StaticTag{}, kDefaultCommands);

// ── Row Delta Computation & Application (matching Delta.h & ApplyDelta.h) ───

struct RowDiffResult {
    Ordered removed = Ordered::array();
    Ordered inserted = Ordered::array();
    Ordered order = Ordered::array();
    std::optional<bool> present;

    bool empty() const {
        return removed.empty() && inserted.empty() && order.empty() && !present.has_value();
    }

    Ordered toRowDeltaJson() const {
        Ordered obj = Ordered::object();
        obj["removed"] = removed;
        obj["inserted"] = inserted;
        if (!order.empty()) {
            obj["order"] = order;
        }
        if (present.has_value()) {
            obj["present"] = *present;
        }
        return obj;
    }
};

RowDiffResult diffRowArrays(
    const Ordered& beforeArr,
    const Ordered& afterArr,
    bool wasPresent,
    bool isPresent,
    std::string_view itemKey) {
    RowDiffResult out;
    if (wasPresent != isPresent) {
        out.present = isPresent;
    }
    if (beforeArr == afterArr) {
        return out;
    }

    std::unordered_map<std::string, std::size_t> oldIndices;
    oldIndices.reserve(beforeArr.size());
    for (std::size_t i = 0; i < beforeArr.size(); ++i) {
        oldIndices.emplace(getStringOr(beforeArr[i], "id"), i);
    }

    bool reordered = false;
    std::optional<std::size_t> lastKept;
    std::unordered_set<std::string> insertedIds;

    for (std::size_t i = 0; i < afterArr.size(); ++i) {
        const Ordered& row = afterArr[i];
        const std::string id = getStringOr(row, "id");
        const auto it = oldIndices.find(id);
        if (it != oldIndices.end()) {
            const std::size_t prior = it->second;
            if (beforeArr[prior] == row) {
                if (lastKept.has_value() && prior < *lastKept) {
                    reordered = true;
                }
                lastKept = prior;
                oldIndices.erase(it);
                continue;
            }
        }
        Ordered entry = Ordered::object();
        entry["index"] = static_cast<std::int64_t>(i);
        entry[std::string(itemKey)] = row;
        out.inserted.push_back(std::move(entry));
        insertedIds.insert(id);
    }

    for (const auto& entry : beforeArr) {
        const std::string id = getStringOr(entry, "id");
        if (oldIndices.find(id) != oldIndices.end()) {
            out.removed.push_back(id);
        }
    }

    if (reordered) {
        for (const auto& entry : afterArr) {
            const std::string id = getStringOr(entry, "id");
            if (insertedIds.find(id) == insertedIds.end()) {
                out.order.push_back(id);
            }
        }
    }
    return out;
}

bool applyRowDiff(
    Ordered& rows,
    bool& present,
    std::string_view itemKey,
    const Ordered& patch,
    std::string& errOut) {
    if (!patch.is_object()) {
        errOut = "Row delta must be an object";
        return false;
    }
    const Ordered* removedVal = findField(patch, "removed");
    const Ordered* insertedVal = findField(patch, "inserted");
    const Ordered* orderVal = findField(patch, "order");
    const Ordered* presentVal = findField(patch, "present");

    if ((removedVal != nullptr && !removedVal->is_array()) ||
        (insertedVal != nullptr && !insertedVal->is_array()) ||
        (orderVal != nullptr && !orderVal->is_array()) ||
        (presentVal != nullptr && !presentVal->is_boolean())) {
        errOut = "Malformed row delta fields";
        return false;
    }

    if (presentVal != nullptr) {
        present = presentVal->get<bool>();
    }

    const Ordered emptyArr = Ordered::array();
    const Ordered& removed = removedVal != nullptr ? *removedVal : emptyArr;
    const Ordered& inserted = insertedVal != nullptr ? *insertedVal : emptyArr;

    if (removed.empty() && inserted.empty() && orderVal == nullptr) {
        if (!present && !rows.empty()) {
            errOut = "Cannot mark non-empty row list as not present";
            return false;
        }
        return true;
    }

    if (!rows.is_array()) {
        rows = Ordered::array();
    }
    if (removed.size() > rows.size()) {
        errOut = "Row delta removes more rows than exist";
        return false;
    }

    std::unordered_map<std::string, std::size_t> oldIndices;
    oldIndices.reserve(rows.size());
    for (std::size_t i = 0; i < rows.size(); ++i) {
        oldIndices.emplace(getStringOr(rows[i], "id"), i);
    }

    std::unordered_set<std::string> removedIds;
    for (const auto& entry : removed) {
        if (!isNonEmptyString(entry)) {
            errOut = "Row delta removed ID must be non-empty string";
            return false;
        }
        const std::string id = entry.get<std::string>();
        if (oldIndices.find(id) == oldIndices.end() || !removedIds.insert(id).second) {
            errOut = "Row delta references missing or duplicate removed ID: " + id;
            return false;
        }
    }

    std::vector<Ordered> working;
    if (orderVal != nullptr) {
        if (orderVal->size() != rows.size() - removedIds.size()) {
            errOut = "Row delta order length mismatch";
            return false;
        }
        std::unordered_set<std::string> kept;
        working.reserve(orderVal->size() + inserted.size());
        for (const auto& entry : *orderVal) {
            if (!isNonEmptyString(entry)) {
                errOut = "Row delta order ID must be non-empty string";
                return false;
            }
            const std::string id = entry.get<std::string>();
            const auto it = oldIndices.find(id);
            if (it == oldIndices.end() || removedIds.find(id) != removedIds.end() || !kept.insert(id).second) {
                errOut = "Row delta order references invalid ID: " + id;
                return false;
            }
            working.push_back(rows[it->second]);
        }
    } else {
        working.reserve(rows.size() - removedIds.size() + inserted.size());
        for (const auto& r : rows) {
            const std::string id = getStringOr(r, "id");
            if (removedIds.find(id) == removedIds.end()) {
                working.push_back(r);
            }
        }
    }

    std::unordered_set<std::string> insertedIds;
    std::int64_t lastIndex = -1;
    for (const auto& entry : inserted) {
        if (!entry.is_object()) {
            errOut = "Row delta inserted entry must be an object";
            return false;
        }
        std::int64_t at = -1;
        const Ordered* idxVal = findField(entry, "index");
        const Ordered* rowVal = findField(entry, itemKey);
        if (idxVal == nullptr || !isSignedInt(*idxVal, at) ||
            rowVal == nullptr || !rowVal->is_object()) {
            errOut = "Row delta inserted entry missing valid index or item";
            return false;
        }
        const std::string id = getStringOr(*rowVal, "id");
        const bool existed = oldIndices.find(id) != oldIndices.end();
        const std::int64_t maxAllowed = static_cast<std::int64_t>(
            std::min<std::uint64_t>(
                static_cast<std::uint64_t>(working.size()),
                static_cast<std::uint64_t>(kMaxSafeIndex)));
        if (at < 0 || at > maxAllowed || at <= lastIndex ||
            id.empty() || !insertedIds.insert(id).second ||
            (existed && removedIds.find(id) == removedIds.end())) {
            errOut = "Invalid row delta insertion index or duplicate ID: " + id;
            return false;
        }
        working.insert(working.begin() + static_cast<std::ptrdiff_t>(at), *rowVal);
        lastIndex = at;
    }

    if (!present && !working.empty()) {
        errOut = "Row list marked absent is non-empty";
        return false;
    }

    Ordered nextRows = Ordered::array();
    for (auto& r : working) {
        nextRows.push_back(std::move(r));
    }
    rows = std::move(nextRows);
    return true;
}

bool isTopLevelRowKey(std::string_view key) {
    return key == "clips" || key == "tracks" || key == "markers" || key == "mediaTracks";
}

} // namespace

// ── Public Domain Classification & Registry API ─────────────────────────────

std::string_view domainToString(MutationDomain domain) noexcept {
    switch (domain) {
        case MutationDomain::Markers:
            return "markers";
        case MutationDomain::Clips:
            return "clips";
        case MutationDomain::Tracks:
            return "tracks";
        case MutationDomain::Meta:
            return "meta";
        case MutationDomain::Global:
            return "global";
    }
    return "global";
}

bool areDomainsIndependent(MutationDomain a, MutationDomain b) noexcept {
    return (a == MutationDomain::Markers && b == MutationDomain::Clips) ||
           (a == MutationDomain::Clips && b == MutationDomain::Markers);
}

CommandRegistry::CommandRegistry(std::span<const CommandSpec> specs) {
    auto storage = std::make_shared<OwnedStorage>();
    storage->names.reserve(specs.size());
    storage->specs.reserve(specs.size());
    for (const auto& spec : specs) {
        storage->names.emplace_back(spec.name);
        storage->specs.push_back(CommandSpec{storage->names.back(), spec.domain, spec.handler});
    }
    owned_ = std::move(storage);
}

std::size_t CommandRegistry::size() const noexcept {
    return owned_ ? owned_->specs.size() : staticSpecs_.size();
}

std::span<const CommandSpec> CommandRegistry::entries() const noexcept {
    return owned_ ? std::span<const CommandSpec>(owned_->specs) : staticSpecs_;
}

const CommandSpec* CommandRegistry::find(std::string_view opName) const noexcept {
    for (const auto& spec : entries()) {
        if (spec.name == opName) {
            return &spec;
        }
    }
    return nullptr;
}

const CommandRegistry& defaultCommandRegistry() noexcept {
    return kDefaultRegistry;
}

MutationDomain classifyOpDomain(std::string_view opName) noexcept {
    const CommandSpec* spec = defaultCommandRegistry().find(opName);
    if (spec != nullptr) {
        return spec->domain;
    }
    return MutationDomain::Global;
}

MutationDomain classifyDeltaDomain(const savejson::Ordered& delta) noexcept {
    if (!delta.is_object()) {
        return MutationDomain::Global;
    }
    const auto nonEmptyArray = [&](std::string_view key) {
        const Ordered* v = findField(delta, key);
        return v != nullptr && v->is_array() && !v->empty();
    };
    const bool hasClips =
        nonEmptyArray("removed") || nonEmptyArray("inserted") ||
        nonEmptyArray("clipOrder") || hasKey(delta, "clipsPresent");
    const bool hasTracks = hasKey(delta, "tracks");
    const bool hasMarkers = hasKey(delta, "markers");
    const bool hasMeta = hasKey(delta, "metadata") || hasKey(delta, "mediaTracks");

    const int count = (hasClips ? 1 : 0) + (hasTracks ? 1 : 0) +
                      (hasMarkers ? 1 : 0) + (hasMeta ? 1 : 0);
    if (count == 0) {
        return MutationDomain::Meta;
    }
    if (count > 1) {
        return MutationDomain::Global;
    }
    if (hasMarkers) {
        return MutationDomain::Markers;
    }
    if (hasClips) {
        return MutationDomain::Clips;
    }
    if (hasTracks) {
        return MutationDomain::Tracks;
    }
    return MutationDomain::Meta;
}

bool canRebaseIndependent(
    std::string_view incomingOpName,
    std::span<const std::string_view> interveningOpNames) noexcept {
    const MutationDomain incoming = classifyOpDomain(incomingOpName);
    if (incoming != MutationDomain::Markers && incoming != MutationDomain::Clips) {
        return false;
    }
    for (const auto prev : interveningOpNames) {
        if (!areDomainsIndependent(incoming, classifyOpDomain(prev))) {
            return false;
        }
    }
    return true;
}

std::optional<MutationDomain> classifyOpSpecDomain(std::string_view opOrJson) {
    // Trim leading/trailing ASCII whitespace
    std::size_t start = 0;
    while (start < opOrJson.size() && (opOrJson[start] == ' ' || opOrJson[start] == '\t' ||
                                       opOrJson[start] == '\r' || opOrJson[start] == '\n')) {
        ++start;
    }
    std::size_t end = opOrJson.size();
    while (end > start && (opOrJson[end - 1U] == ' ' || opOrJson[end - 1U] == '\t' ||
                           opOrJson[end - 1U] == '\r' || opOrJson[end - 1U] == '\n')) {
        --end;
    }
    const std::string_view trimmed = opOrJson.substr(start, end - start);
    if (trimmed.empty()) {
        return std::nullopt;
    }

    if (trimmed.front() == '{' || trimmed.front() == '[') {
        Ordered parsed;
        std::string parseErr;
        if (!savejson::parseStrict(trimmed, parsed, parseErr, savejson::kMaxJsonDepth)) {
            return std::nullopt;
        }
        if (parsed.is_object()) {
            const std::string opName = getStringOr(parsed, "op");
            if (opName.empty()) {
                return std::nullopt;
            }
            return classifyOpDomain(opName);
        }
        if (parsed.is_array()) {
            if (parsed.empty()) {
                return MutationDomain::Global;
            }
            std::optional<MutationDomain> unified;
            for (const auto& entry : parsed) {
                std::string name;
                if (entry.is_string()) {
                    name = entry.get<std::string>();
                } else if (entry.is_object()) {
                    name = getStringOr(entry, "op");
                }
                if (name.empty()) {
                    return std::nullopt;
                }
                const MutationDomain d = classifyOpDomain(name);
                if (!unified.has_value()) {
                    unified = d;
                } else if (*unified != d) {
                    return MutationDomain::Global;
                }
            }
            return unified.value_or(MutationDomain::Global);
        }
        return std::nullopt;
    }

    return classifyOpDomain(trimmed);
}

// ── Outcome Serialization Helper ────────────────────────────────────────────

std::string serializeOpOutcomeEnvelope(const TimelineOpOutcome& out, bool includeDocument) {
    Ordered env = Ordered::object();
    env["ok"] = true;
    env["changed"] = out.changed;
    env["revision"] = out.revision;
    if (!out.domain.empty()) {
        env["domain"] = out.domain;
    }
    if (includeDocument) {
        env["document"] = out.document;
    }
    env["delta"] = out.delta;
    env["inverseDelta"] = out.inverseDelta;
    env["idMap"] = out.idMap;
    return savejson::stringifyExact(env, 0);
}

std::string serializeDeltaOutcomeEnvelope(const TimelineApplyDeltaOutcome& out, bool includeDocument) {
    Ordered env = Ordered::object();
    env["ok"] = true;
    env["changed"] = out.changed;
    env["revision"] = out.revision;
    if (!out.domain.empty()) {
        env["domain"] = out.domain;
    }
    if (includeDocument) {
        env["document"] = out.document;
    }
    env["inverseDelta"] = out.inverseDelta;
    return savejson::stringifyExact(env, 0);
}

// Applies one op to `working` (outer root when wrapped, doc itself when bare),
// routing envelope metadata writes cleanly so each field is written exactly once (CPP-22).
OpExecResult executeOpOnWorking(
    const CommandSpec& spec,
    std::string_view opName,
    Ordered& working,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    const bool touchesEnvelopeName =
        wrapped && (opName == "setTimelineMeta" || opName == "replaceTimeline") && hasKey(op, "name");

    if (touchesEnvelopeName) {
        const Ordered& nameVal = op.at("name");
        if (!nameVal.is_string()) {
            return makeOpError("invalid_argument", std::string(opName) + ".name must be string");
        }
        Ordered innerOp = op;
        innerOp.erase("name");
        // Write inner fields first (without "name"), then update envelope working["name"].
        // Never retain an inner reference across structural edits to `working` (CPP-1).
        OpExecResult res;
        if (opName == "setTimelineMeta" && innerOp.size() == 1U) {
            // Only "name" was supplied: inner doc untouched.
            res = OpExecResult{true, false, {}, {}, Ordered::object()};
        } else {
            Ordered& inner = innerDocRef(working, wrapped);
            res = spec.handler(inner, innerOp, idSeed, batchOpIndex);
            if (!res.ok) {
                return res;
            }
        }
        const bool hadEnvName = hasKey(working, "name");
        if (!hadEnvName || working.at("name") != nameVal) {
            working["name"] = nameVal;
            res.changed = true;
        }
        return res;
    }

    Ordered& inner = innerDocRef(working, wrapped);
    return spec.handler(inner, op, idSeed, batchOpIndex);
}

// ── TimelineDocumentCore Implementation ─────────────────────────────────────

savejson::Ordered TimelineDocumentCore::makeDefaultDocument() {
    Ordered doc = Ordered::object();
    doc["fps"] = 30;
    doc["width"] = 1920;
    doc["height"] = 1080;
    doc["durationMs"] = 0;
    doc["tracks"] = Ordered::array();
    doc["clips"] = Ordered::array();
    doc["markers"] = Ordered::array();
    return doc;
}

TimelineDocumentCore::TimelineDocumentCore(const CommandRegistry& registry)
    : registry_(registry), doc_(makeDefaultDocument()), wrapped_(false), revision_(0) {}

savejson::Ordered TimelineDocumentCore::computeDelta(
    const savejson::Ordered& beforeRoot,
    const savejson::Ordered& afterRoot,
    bool wrapped) {
    const Ordered& before = innerDocConstRef(beforeRoot, wrapped);
    const Ordered& after = innerDocConstRef(afterRoot, wrapped);

    Ordered delta = Ordered::object();
    delta["kind"] = "timeline";

    const Ordered emptyArr = Ordered::array();

    // 1. Clips
    const bool hadClips = hasKey(before, "clips") && before.at("clips").is_array();
    const bool hasClips = hasKey(after, "clips") && after.at("clips").is_array();
    const RowDiffResult clipDiff = diffRowArrays(
        hadClips ? before.at("clips") : emptyArr,
        hasClips ? after.at("clips") : emptyArr,
        hadClips,
        hasClips,
        "clip");
    if (!clipDiff.empty()) {
        delta["removed"] = clipDiff.removed;
        delta["inserted"] = clipDiff.inserted;
        if (!clipDiff.order.empty()) {
            delta["clipOrder"] = clipDiff.order;
        }
        if (clipDiff.present.has_value()) {
            delta["clipsPresent"] = *clipDiff.present;
        }
    }

    // 2. Tracks
    const bool hadTracks = hasKey(before, "tracks") && before.at("tracks").is_array();
    const bool hasTracks = hasKey(after, "tracks") && after.at("tracks").is_array();
    const RowDiffResult trackDiff = diffRowArrays(
        hadTracks ? before.at("tracks") : emptyArr,
        hasTracks ? after.at("tracks") : emptyArr,
        hadTracks,
        hasTracks,
        "track");
    if (!trackDiff.empty()) {
        delta["tracks"] = trackDiff.toRowDeltaJson();
    }

    // 3. Markers
    const bool hadMarkers = hasKey(before, "markers") && before.at("markers").is_array();
    const bool hasMarkers = hasKey(after, "markers") && after.at("markers").is_array();
    const RowDiffResult markerDiff = diffRowArrays(
        hadMarkers ? before.at("markers") : emptyArr,
        hasMarkers ? after.at("markers") : emptyArr,
        hadMarkers,
        hasMarkers,
        "marker");
    if (!markerDiff.empty()) {
        delta["markers"] = markerDiff.toRowDeltaJson();
    }

    // 4. MediaTracks (only when both sides have unique IDs if present)
    const bool hadMt = hasKey(before, "mediaTracks") && before.at("mediaTracks").is_array();
    const bool hasMt = hasKey(after, "mediaTracks") && after.at("mediaTracks").is_array();
    const bool canDiffMt =
        (!hadMt || hasUniqueRowIds(before.at("mediaTracks"))) &&
        (!hasMt || hasUniqueRowIds(after.at("mediaTracks")));
    if (canDiffMt) {
        const RowDiffResult mtDiff = diffRowArrays(
            hadMt ? before.at("mediaTracks") : emptyArr,
            hasMt ? after.at("mediaTracks") : emptyArr,
            hadMt,
            hasMt,
            "mediaTrack");
        if (!mtDiff.empty()) {
            delta["mediaTracks"] = mtDiff.toRowDeltaJson();
        }
    }

    // 5. Metadata (partitioned cleanly between envelope and inner doc so set & unset are strictly disjoint, CPP-22).
    Ordered setObj = Ordered::object();
    Ordered unsetArr = Ordered::array();
    std::unordered_set<std::string> envelopeHandled;
    std::unordered_set<std::string> setKeys;
    std::unordered_set<std::string> unsetKeys;

    if (wrapped) {
        for (const auto& [k, v] : afterRoot.items()) {
            if (k == "document") {
                continue;
            }
            envelopeHandled.insert(k);
            const auto prevIt = beforeRoot.find(k);
            if (prevIt == beforeRoot.end() || *prevIt != v) {
                if (setKeys.insert(k).second) {
                    setObj[k] = v;
                }
            }
        }
        for (const auto& [k, v] : beforeRoot.items()) {
            if (k == "document") {
                continue;
            }
            envelopeHandled.insert(k);
            if (afterRoot.find(k) == afterRoot.end()) {
                if (setKeys.find(k) == setKeys.end() && unsetKeys.insert(k).second) {
                    unsetArr.push_back(k);
                }
            }
        }
    }

    for (const auto& [k, v] : after.items()) {
        if (isTopLevelRowKey(k) && (k != "mediaTracks" || canDiffMt)) {
            continue;
        }
        if (envelopeHandled.find(k) != envelopeHandled.end()) {
            continue;
        }
        const auto prevIt = before.find(k);
        if (prevIt == before.end() || *prevIt != v) {
            if (unsetKeys.find(k) == unsetKeys.end() && setKeys.insert(k).second) {
                setObj[k] = v;
            }
        }
    }
    for (const auto& [k, v] : before.items()) {
        if (isTopLevelRowKey(k) && (k != "mediaTracks" || canDiffMt)) {
            continue;
        }
        if (envelopeHandled.find(k) != envelopeHandled.end()) {
            continue;
        }
        if (after.find(k) == after.end()) {
            if (setKeys.find(k) == setKeys.end() && unsetKeys.insert(k).second) {
                unsetArr.push_back(k);
            }
        }
    }

    if (!setObj.empty() || !unsetArr.empty()) {
        Ordered meta = Ordered::object();
        meta["set"] = std::move(setObj);
        meta["unset"] = std::move(unsetArr);
        delta["metadata"] = std::move(meta);
    }

    return delta;
}

TimelineOpOutcome TimelineDocumentCore::init(
    std::string_view initialJson,
    bool includeDocument,
    std::string* preSerializedEnvelope) {
    Ordered parsed;
    bool wrapped = false;

    if (initialJson.empty()) {
        parsed = makeDefaultDocument();
    } else {
        std::string parseErr;
        if (!savejson::parseStrict(initialJson, parsed, parseErr, savejson::kMaxJsonDepth)) {
            return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
        }
        if (!parsed.is_object()) {
            return makeOutcomeError("invalid_argument", "Initial timeline document must be a JSON object", revision_);
        }
        if (!hasKey(parsed, "clips") && !hasKey(parsed, "tracks") &&
            hasKey(parsed, "document") && parsed.at("document").is_object()) {
            wrapped = true;
        }
        const Ordered& inner = innerDocConstRef(parsed, wrapped);
        if (const Ordered* t = findField(inner, "tracks"); t != nullptr && !hasUniqueRowIds(*t)) {
            return makeOutcomeError("invalid_argument", "Timeline tracks must have unique non-empty IDs", revision_);
        }
        if (const Ordered* c = findField(inner, "clips"); c != nullptr && !hasUniqueRowIds(*c)) {
            return makeOutcomeError("invalid_argument", "Timeline clips must have unique non-empty IDs", revision_);
        }
        if (const Ordered* m = findField(inner, "markers"); m != nullptr && !hasUniqueRowIds(*m)) {
            return makeOutcomeError("invalid_argument", "Timeline markers must have unique non-empty IDs", revision_);
        }
    }

    // Prepare outcome and optional serialization BEFORE committing live state (CPP-6).
    TimelineOpOutcome out;
    out.ok = true;
    out.changed = true;
    out.revision = 0;
    out.domain = "global";
    out.document = includeDocument ? parsed : Ordered::object();
    out.delta = Ordered::object();
    out.inverseDelta = Ordered::object();
    out.idMap = Ordered::object();

    std::string serialized;
    if (preSerializedEnvelope != nullptr) {
        serialized = serializeOpOutcomeEnvelope(out, includeDocument);
    }

    // Nonthrowing commit.
    doc_.swap(parsed);
    wrapped_ = wrapped;
    revision_ = 0;
    if (preSerializedEnvelope != nullptr) {
        *preSerializedEnvelope = std::move(serialized);
    }
    return out;
}

TimelineOpOutcome TimelineDocumentCore::applyOp(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    bool includeDocument,
    std::string* preSerializedEnvelope) {
    Ordered op;
    std::string parseErr;
    if (!savejson::parseStrict(opJson, op, parseErr, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }
    if (!op.is_object()) {
        return makeOutcomeError("invalid_argument", "Timeline op must be a JSON object", revision_);
    }
    const std::string opName = getStringOr(op, "op");
    if (opName.empty()) {
        return makeOutcomeError("invalid_argument", "Timeline op requires a non-empty 'op' discriminator", revision_);
    }
    const CommandSpec* spec = registry_.find(opName);
    if (spec == nullptr) {
        return makeOutcomeError("unknown_operation", "Unknown timeline op: " + opName, revision_);
    }

    Ordered working = doc_;
    OpExecResult res = executeOpOnWorking(*spec, opName, working, wrapped_, op, idSeed, batchOpIndex);
    if (!res.ok) {
        return makeOutcomeError(std::move(res.errorCode), std::move(res.errorMessage), revision_);
    }

    const bool netChanged = (working != doc_);
    if (netChanged && revision_ == std::numeric_limits<std::int64_t>::max()) {
        return makeOutcomeError("revision_overflow", "Document revision overflow", revision_);
    }
    if (netChanged && !savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_argument", "Resulting document exceeds maximum JSON nesting depth", revision_);
    }

    const std::int64_t nextRevision = netChanged ? (revision_ + 1) : revision_;
    Ordered delta = Ordered::object();
    Ordered inverseDelta = Ordered::object();
    if (netChanged) {
        delta = computeDelta(doc_, working, wrapped_);
        inverseDelta = computeDelta(working, doc_, wrapped_);
    }

    // Prepare entire outcome and optional serialization BEFORE committing live state (CPP-6).
    TimelineOpOutcome out;
    out.ok = true;
    out.changed = netChanged;
    out.revision = nextRevision;
    out.domain = std::string(domainToString(spec->domain));
    out.document = includeDocument ? (netChanged ? working : doc_) : Ordered::object();
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(res.idMap);

    std::string serialized;
    if (preSerializedEnvelope != nullptr) {
        serialized = serializeOpOutcomeEnvelope(out, includeDocument);
    }

    // Nonthrowing commit.
    if (netChanged) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    if (preSerializedEnvelope != nullptr) {
        *preSerializedEnvelope = std::move(serialized);
    }
    return out;
}

TimelineOpOutcome TimelineDocumentCore::applyBatch(
    std::string_view opsJson,
    std::string_view idSeed,
    bool includeDocument,
    std::string* preSerializedEnvelope) {
    Ordered ops;
    std::string parseErr;
    if (!savejson::parseStrict(opsJson, ops, parseErr, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }
    if (!ops.is_array()) {
        return makeOutcomeError("invalid_argument", "Timeline applyBatch requires a JSON array of ops", revision_);
    }
    if (ops.empty() || ops.size() > kMaxTimelineBatchOps) {
        return makeOutcomeError("invalid_argument", "Timeline applyBatch requires between 1 and 64 ops", revision_);
    }

    Ordered working = doc_;
    Ordered mergedIdMap = Ordered::object();
    std::optional<MutationDomain> batchDomain;

    for (std::size_t i = 0; i < ops.size(); ++i) {
        if (!ops[i].is_object()) {
            return makeOutcomeError("invalid_argument", "Batch member must be an object", revision_, i);
        }
        const std::string opName = getStringOr(ops[i], "op");
        const CommandSpec* spec = registry_.find(opName);
        if (spec == nullptr) {
            return makeOutcomeError("unknown_operation", "Unknown timeline op: " + opName, revision_, i);
        }

        if (!batchDomain.has_value()) {
            batchDomain = spec->domain;
        } else if (*batchDomain != spec->domain) {
            batchDomain = MutationDomain::Global;
        }

        OpExecResult res = executeOpOnWorking(
            *spec, opName, working, wrapped_, ops[i], idSeed, static_cast<std::uint64_t>(i));
        if (!res.ok) {
            return makeOutcomeError(std::move(res.errorCode), std::move(res.errorMessage), revision_, i);
        }
        if (res.idMap.is_object()) {
            for (const auto& [k, v] : res.idMap.items()) {
                mergedIdMap[k] = v;
                mergedIdMap[std::to_string(i) + "." + k] = v;
            }
        }
    }

    const bool netChanged = (working != doc_);
    if (netChanged && revision_ == std::numeric_limits<std::int64_t>::max()) {
        return makeOutcomeError("revision_overflow", "Document revision overflow", revision_);
    }
    if (netChanged && !savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_argument", "Resulting document exceeds maximum JSON nesting depth", revision_);
    }

    const std::int64_t nextRevision = netChanged ? (revision_ + 1) : revision_;
    Ordered delta = Ordered::object();
    Ordered inverseDelta = Ordered::object();
    if (netChanged) {
        delta = computeDelta(doc_, working, wrapped_);
        inverseDelta = computeDelta(working, doc_, wrapped_);
    }

    // Prepare entire outcome and optional serialization BEFORE committing live state (CPP-6).
    TimelineOpOutcome out;
    out.ok = true;
    out.changed = netChanged;
    out.revision = nextRevision;
    out.domain = std::string(domainToString(batchDomain.value_or(MutationDomain::Global)));
    out.document = includeDocument ? (netChanged ? working : doc_) : Ordered::object();
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(mergedIdMap);

    std::string serialized;
    if (preSerializedEnvelope != nullptr) {
        serialized = serializeOpOutcomeEnvelope(out, includeDocument);
    }

    // Nonthrowing commit.
    if (netChanged) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    if (preSerializedEnvelope != nullptr) {
        *preSerializedEnvelope = std::move(serialized);
    }
    return out;
}

TimelineApplyDeltaOutcome TimelineDocumentCore::applyDelta(
    std::string_view deltaJson,
    bool includeDocument,
    std::string* preSerializedEnvelope) {
    TimelineApplyDeltaOutcome out;
    Ordered delta;
    std::string parseErr;
    if (!savejson::parseStrict(deltaJson, delta, parseErr, savejson::kMaxJsonDepth)) {
        out.errorCode = "invalid_json";
        out.errorMessage = std::move(parseErr);
        out.revision = revision_;
        return out;
    }
    if (!delta.is_object()) {
        out.errorCode = "invalid_argument";
        out.errorMessage = "Timeline delta must be a JSON object";
        out.revision = revision_;
        return out;
    }
    if (delta.empty()) {
        out.ok = true;
        out.changed = false;
        out.revision = revision_;
        out.domain = "meta";
        out.document = includeDocument ? doc_ : Ordered::object();
        out.inverseDelta = Ordered::object();
        if (preSerializedEnvelope != nullptr) {
            *preSerializedEnvelope = serializeDeltaOutcomeEnvelope(out, includeDocument);
        }
        return out;
    }
    if (getStringOr(delta, "kind") != "timeline") {
        out.errorCode = "invalid_argument";
        out.errorMessage = "Timeline delta requires kind == 'timeline'";
        out.revision = revision_;
        return out;
    }

    Ordered working = doc_;
    std::string err;

    // 1. Clips
    if (hasKey(delta, "removed") || hasKey(delta, "inserted") ||
        hasKey(delta, "clipOrder") || hasKey(delta, "clipsPresent")) {
        Ordered clipPatch = Ordered::object();
        if (const Ordered* v = findField(delta, "removed")) {
            clipPatch["removed"] = *v;
        }
        if (const Ordered* v = findField(delta, "inserted")) {
            clipPatch["inserted"] = *v;
        }
        if (const Ordered* v = findField(delta, "clipOrder")) {
            clipPatch["order"] = *v;
        }
        if (const Ordered* v = findField(delta, "clipsPresent")) {
            clipPatch["present"] = *v;
        }
        Ordered& inner = innerDocRef(working, wrapped_);
        bool present = hasKey(inner, "clips") && inner.at("clips").is_array();
        Ordered rows = present ? inner.at("clips") : Ordered::array();
        if (!applyRowDiff(rows, present, "clip", clipPatch, err)) {
            out.errorCode = "invalid_argument";
            out.errorMessage = err;
            out.revision = revision_;
            return out;
        }
        if (present) {
            inner["clips"] = std::move(rows);
        } else {
            inner.erase("clips");
        }
    }

    // 2. Tracks
    if (const Ordered* trackPatch = findField(delta, "tracks")) {
        Ordered& inner = innerDocRef(working, wrapped_);
        bool present = hasKey(inner, "tracks") && inner.at("tracks").is_array();
        Ordered rows = present ? inner.at("tracks") : Ordered::array();
        if (!applyRowDiff(rows, present, "track", *trackPatch, err)) {
            out.errorCode = "invalid_argument";
            out.errorMessage = err;
            out.revision = revision_;
            return out;
        }
        if (present) {
            inner["tracks"] = std::move(rows);
        } else {
            inner.erase("tracks");
        }
    }

    // 3. Markers
    if (const Ordered* markerPatch = findField(delta, "markers")) {
        Ordered& inner = innerDocRef(working, wrapped_);
        bool present = hasKey(inner, "markers") && inner.at("markers").is_array();
        Ordered rows = present ? inner.at("markers") : Ordered::array();
        if (!applyRowDiff(rows, present, "marker", *markerPatch, err)) {
            out.errorCode = "invalid_argument";
            out.errorMessage = err;
            out.revision = revision_;
            return out;
        }
        if (present) {
            inner["markers"] = std::move(rows);
        } else {
            inner.erase("markers");
        }
    }

    // 4. MediaTracks
    if (const Ordered* mtPatch = findField(delta, "mediaTracks")) {
        Ordered& inner = innerDocRef(working, wrapped_);
        bool present = hasKey(inner, "mediaTracks") && inner.at("mediaTracks").is_array();
        Ordered rows = present ? inner.at("mediaTracks") : Ordered::array();
        if (!applyRowDiff(rows, present, "mediaTrack", *mtPatch, err)) {
            out.errorCode = "invalid_argument";
            out.errorMessage = err;
            out.revision = revision_;
            return out;
        }
        if (present) {
            inner["mediaTracks"] = std::move(rows);
        } else {
            inner.erase("mediaTracks");
        }
    }

    // 5. Metadata — process envelope changes FIRST and NEVER hold an inner ref
    // across structural edits to `working` (CPP-1, CPP-22).
    if (const Ordered* meta = findField(delta, "metadata")) {
        if (!meta->is_object()) {
            out.errorCode = "invalid_argument";
            out.errorMessage = "metadata delta must be an object";
            out.revision = revision_;
            return out;
        }
        const Ordered* setVal = findField(*meta, "set");
        const Ordered* unsetVal = findField(*meta, "unset");
        if ((setVal != nullptr && !setVal->is_object()) ||
            (unsetVal != nullptr && !unsetVal->is_array())) {
            out.errorCode = "invalid_argument";
            out.errorMessage = "metadata delta requires object 'set' and array 'unset'";
            out.revision = revision_;
            return out;
        }

        // Validate keys and separate envelope vs inner edits before mutating `working`.
        std::vector<std::pair<std::string, Ordered>> envSets;
        std::vector<std::pair<std::string, Ordered>> innerSets;
        std::vector<std::string> envUnsets;
        std::vector<std::string> innerUnsets;

        if (setVal != nullptr) {
            for (const auto& [k, v] : setVal->items()) {
                if (k == "clips" || k == "tracks" || k == "markers" || k == "document") {
                    out.errorCode = "invalid_argument";
                    out.errorMessage = "metadata delta cannot set row arrays or document";
                    out.revision = revision_;
                    return out;
                }
                if (wrapped_ && (isEnvelopeField(k) || hasKey(working, k))) {
                    envSets.emplace_back(k, v);
                } else {
                    innerSets.emplace_back(k, v);
                }
            }
        }
        if (unsetVal != nullptr) {
            for (const auto& kVal : *unsetVal) {
                if (!kVal.is_string()) {
                    out.errorCode = "invalid_argument";
                    out.errorMessage = "metadata unset key must be string";
                    out.revision = revision_;
                    return out;
                }
                const std::string k = kVal.get<std::string>();
                if (k == "clips" || k == "tracks" || k == "markers" || k == "document") {
                    out.errorCode = "invalid_argument";
                    out.errorMessage = "metadata delta cannot unset row arrays or document";
                    out.revision = revision_;
                    return out;
                }
                if (wrapped_ && hasKey(working, k)) {
                    envUnsets.push_back(k);
                } else if (wrapped_ && isEnvelopeField(k) && !hasKey(innerDocConstRef(working, wrapped_), k)) {
                    envUnsets.push_back(k);
                } else {
                    innerUnsets.push_back(k);
                }
            }
        }

        // Apply envelope edits first (may reallocate `working`).
        for (const auto& [k, v] : envSets) {
            working[k] = v;
        }
        for (const auto& k : envUnsets) {
            working.erase(k);
        }

        // Reacquire inner reference AFTER all envelope structural edits (CPP-1).
        if (!innerSets.empty() || !innerUnsets.empty()) {
            Ordered& inner = innerDocRef(working, wrapped_);
            for (const auto& [k, v] : innerSets) {
                inner[k] = v;
            }
            for (const auto& k : innerUnsets) {
                inner.erase(k);
            }
        }
    }

    const bool changed = (working != doc_);
    if (changed && revision_ == std::numeric_limits<std::int64_t>::max()) {
        out.errorCode = "revision_overflow";
        out.errorMessage = "Document revision overflow";
        out.revision = revision_;
        return out;
    }
    if (changed && !savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
        out.errorCode = "invalid_argument";
        out.errorMessage = "Resulting document exceeds maximum JSON nesting depth";
        out.revision = revision_;
        return out;
    }

    const std::int64_t nextRevision = changed ? (revision_ + 1) : revision_;
    Ordered inverseDelta = Ordered::object();
    if (changed) {
        inverseDelta = computeDelta(working, doc_, wrapped_);
    }

    // Prepare entire outcome and optional serialization BEFORE committing live state (CPP-6).
    out.ok = true;
    out.changed = changed;
    out.revision = nextRevision;
    out.domain = std::string(domainToString(classifyDeltaDomain(delta)));
    out.document = includeDocument ? (changed ? working : doc_) : Ordered::object();
    out.inverseDelta = std::move(inverseDelta);

    std::string serialized;
    if (preSerializedEnvelope != nullptr) {
        serialized = serializeDeltaOutcomeEnvelope(out, includeDocument);
    }

    // Nonthrowing commit.
    if (changed) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    if (preSerializedEnvelope != nullptr) {
        *preSerializedEnvelope = std::move(serialized);
    }
    return out;
}

std::string TimelineDocumentCore::getSnapshot(int indent) const {
    return savejson::stringifyExact(doc_, indent);
}

} // namespace nodetool::document_cores::timeline
