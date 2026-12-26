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
            d >= -9007199254740991.0 && d <= 9007199254740991.0) {
            out = static_cast<std::int64_t>(d);
            return true;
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

std::optional<std::string> resolveIdInList(
    std::string_view input,
    const std::vector<std::string>& authorized) {
    if (input.empty()) {
        return std::nullopt;
    }
    for (const auto& id : authorized) {
        if (id == input) {
            return id;
        }
    }
    if (!isLowerHexOfLength(input, 12U)) {
        return std::nullopt;
    }
    std::optional<std::string> match;
    for (const auto& id : authorized) {
        if (isLowerHexOfLength(id, 32U) && std::string_view(id).starts_with(input)) {
            if (match.has_value()) {
                return std::nullopt;
            }
            match = id;
        }
    }
    return match;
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

std::optional<std::size_t> findTrackIndex(const Ordered& tracks, std::string_view trackId) {
    if (!tracks.is_array()) {
        return std::nullopt;
    }
    const std::vector<std::string> ids = collectRowIds(tracks);
    const auto resolved = resolveIdInList(trackId, ids);
    if (!resolved.has_value()) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < tracks.size(); ++i) {
        if (getStringOr(tracks[i], "id") == *resolved) {
            return i;
        }
    }
    return std::nullopt;
}

std::optional<std::size_t> findClipIndex(const Ordered& clips, std::string_view clipId) {
    if (!clips.is_array()) {
        return std::nullopt;
    }
    const std::vector<std::string> ids = collectRowIds(clips);
    const auto resolved = resolveIdInList(clipId, ids);
    if (!resolved.has_value()) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < clips.size(); ++i) {
        if (getStringOr(clips[i], "id") == *resolved) {
            return i;
        }
    }
    return std::nullopt;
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
    std::string& errOut) {
    primaryIdOut.clear();
    selectedOut.clear();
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
        const auto resolved = resolveIdInList(raw, allIds);
        primaryIdOut = resolved.value_or(raw);
        selectedOut.push_back(primaryIdOut);
        return true;
    }

    std::vector<std::string> rawSel;
    if (!readUniqueStringArray(*selVal, rawSel, false)) {
        errOut = "selectedIds must be a non-empty array of unique non-empty strings";
        return false;
    }
    for (const auto& s : rawSel) {
        const auto resolved = resolveIdInList(s, allIds);
        selectedOut.push_back(resolved.value_or(s));
    }

    if (clipVal != nullptr) {
        if (!isNonEmptyString(*clipVal)) {
            errOut = "clipId must be a non-empty string";
            return false;
        }
        const std::string raw = clipVal->get<std::string>();
        const auto resolved = resolveIdInList(raw, allIds);
        const std::string cid = resolved.value_or(raw);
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
    if (hold || loopedEnd) {
        maxSourceDurationMs.reset();
    }

    const double nextStartMs = (edge == "start") ? (startMs - deltaMs) : startMs;
    const double nextDurationMs = durationMs + deltaMs;

    std::optional<std::int64_t> nextPatternPhase;
    if (isPatternHead) {
        const double basePhase = getDoubleOr(clip, "patternPhaseTicks", 0.0) +
                                 std::round(msToTicks(inPointMs, bpm));
        nextPatternPhase = static_cast<std::int64_t>(basePhase + std::round(msToTicks(-deltaMs, bpm)));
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

    double nextOutPointMs = calcOutPointMs;
    if (maxSourceDurationMs.has_value() &&
        calcOutPointMs > *maxSourceDurationMs &&
        (calcOutPointMs - *maxSourceDurationMs) <= kSourceBoundToleranceMs) {
        nextOutPointMs = *maxSourceDurationMs;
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
    if (maxSourceDurationMs.has_value() && sourceDeltaMs > 0.0 &&
        nextOutPointMs > *maxSourceDurationMs) {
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

// Splits a single clip at `atMs`. Caller verifies startMs < atMs < endMs.
std::pair<Ordered, Ordered> splitSingleClip(
    const Ordered& clip,
    double atMs,
    double bpm,
    std::string_view crossing,
    std::string rightId) {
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

    Ordered left = clip;
    left["durationMs"] = leftDuration;
    if (!isHoldRemap(clip)) {
        left["inPointMs"] = inPointMs;
        left["outPointMs"] = splitSourceMs;
    }
    left.erase("fadeOutMs");
    left.erase("fadeOutShape");

    Ordered right = clip;
    right["id"] = std::move(rightId);
    right["startMs"] = atMs;
    right["durationMs"] = rightDuration;
    if (!isHoldRemap(clip)) {
        right["inPointMs"] = splitSourceMs;
        right["outPointMs"] = outPointMs;
    }
    right.erase("transitionIn");
    right.erase("fadeInMs");
    right.erase("fadeInShape");

    // Split caption words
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
                if (we > leftDuration) {
                    lw["endMs"] = leftDuration;
                }
                leftWords.push_back(std::move(lw));
            }
            if (we > leftDuration) {
                Ordered rw = w;
                rw["startMs"] = std::max(0.0, ws - leftDuration);
                rw["endMs"] = std::max(0.0, we - leftDuration);
                rightWords.push_back(std::move(rw));
            }
        }
        left["caption"]["words"] = std::move(leftWords);
        right["caption"]["words"] = std::move(rightWords);
    }

    // Split MIDI notes
    if (hasKey(clip, "notes") && clip.at("notes").is_array()) {
        const double splitTick = msToTicks(leftDuration, bpm);
        Ordered leftNotes = Ordered::array();
        Ordered rightNotes = Ordered::array();
        for (const auto& n : clip.at("notes")) {
            if (!n.is_object()) {
                continue;
            }
            const double ns = getDoubleOr(n, "startTick", 0.0);
            const double nd = getDoubleOr(n, "durationTicks", 0.0);
            const double ne = ns + nd;
            if (ne <= splitTick) {
                leftNotes.push_back(n);
            } else if (ns >= splitTick) {
                Ordered rn = n;
                rn["startTick"] = ns - splitTick;
                rightNotes.push_back(std::move(rn));
            } else {
                // Crossing note
                Ordered ln = n;
                ln["durationTicks"] = std::max(1.0, splitTick - ns);
                leftNotes.push_back(std::move(ln));
                if (crossing == "split") {
                    Ordered rn = n;
                    rn["startTick"] = 0.0;
                    rn["durationTicks"] = std::max(1.0, ne - splitTick);
                    rightNotes.push_back(std::move(rn));
                }
            }
        }
        left["notes"] = std::move(leftNotes);
        right["notes"] = std::move(rightNotes);
    }

    return {std::move(left), std::move(right)};
}

std::vector<Ordered> clearClipWindow(
    const Ordered& source,
    double startMs,
    double endMs,
    double bpm,
    MintContext& mint) {
    const double cStart = clipStartMs(source);
    const double cEnd = clipEndMs(source);
    if (cEnd <= startMs || cStart >= endMs) {
        return {source};
    }
    if (cStart >= startMs && cEnd <= endMs) {
        return {};
    }
    std::string err;
    if (cStart < startMs && cEnd > endMs) {
        auto [head, rest] = splitSingleClip(source, startMs, bpm, "shorten", mint.nextId());
        auto tailPair = splitSingleClip(rest, endMs, bpm, "shorten", mint.nextId(getStringOr(source, "id") + ".tail"));
        return {std::move(head), std::move(tailPair.second)};
    }
    if (cStart < startMs) {
        auto trimmed = trimSingleClip(source, "end", startMs - cEnd, std::nullopt, bpm, err);
        if (trimmed.has_value()) {
            return {std::move(*trimmed)};
        }
        return {source};
    }
    auto trimmed = trimSingleClip(source, "start", -(endMs - cStart), std::nullopt, bpm, err);
    if (trimmed.has_value()) {
        return {std::move(*trimmed)};
    }
    return {source};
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

Ordered resolveDropOnClips(
    const Ordered& doc,
    const Ordered& clipsIn,
    const std::unordered_set<std::string>& movedIds,
    std::string_view mode,
    const std::unordered_set<std::string>& syncLockOff,
    MintContext& mint) {
    if (mode == "overlap") {
        return clipsIn;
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
        return clipsIn;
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
                    auto pieces = clearClipWindow(c, mStart, mEnd, bpm, mint);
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
        return current;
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
        return clipsIn;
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
            auto [left, right] = splitSingleClip(c, insertMs, bpm, "shorten", mint.nextId(cid + ".right"));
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
    return next;
}

// ── 1. Clip Timing, Trim, Split, Ripple, Slide, Slip, Drop & Range Handlers ─

OpExecResult opMoveClips(Ordered& doc, const Ordered& op, std::string_view /*idSeed*/, std::uint64_t /*batchOpIndex*/) {
    std::unordered_set<std::string> untargeted;
    std::unordered_set<std::string> syncLockOff;
    if (!readOptionalUniqueSet(op, "untargetedTrackIds", untargeted) ||
        !readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "moveClips targeting track lists must contain unique non-empty strings");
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
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr)) {
        return makeOpError("invalid_argument", selErr);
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
    if (!primaryIdx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + primaryId);
    }

    if (framesVal != nullptr) {
        const double start = clipStartMs(clips[*primaryIdx]);
        deltaMs = frameStepMs(start, frames, docFps(doc)) - start;
    }

    if (!toTrackId.empty()) {
        const Ordered& tracks = ensureArrayField(doc, "tracks");
        const auto targetTrackIdx = findTrackIndex(tracks, toTrackId);
        if (!targetTrackIdx.has_value()) {
            return makeOpError("not_found", "Target track not found: " + toTrackId);
        }
        const Ordered& targetTrack = tracks[*targetTrackIdx];
        if (getBoolOr(targetTrack, "locked", false)) {
            return makeOpError("conflict", "Target track is locked");
        }
        toTrackId = getStringOr(targetTrack, "id");
        const std::string mediaType = getStringOr(clips[*primaryIdx], "mediaType");
        if (!mediaType.empty() && !clipFitsTrack(mediaType, getStringOr(targetTrack, "type"))) {
            return makeOpError("invalid_argument", "Clip mediaType does not fit target track");
        }
    }

    std::vector<std::string> editableRoots;
    for (const auto& sid : selectedIds) {
        const auto idx = findClipIndex(clips, sid);
        if (idx.has_value() && !isClipLocked(doc, clips[*idx])) {
            editableRoots.push_back(getStringOr(clips[*idx], "id"));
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
        if (cid == getStringOr(clips[*primaryIdx], "id") && !toTrackId.empty() &&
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
    if (!readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "syncLockOffTrackIds must be unique non-empty strings");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawClipId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawClipId);
    }
    if (isClipLocked(doc, clips[*idx])) {
        return makeOpError("conflict", "Clip or track is locked");
    }

    const double deltaMs = deltaVal->get<double>();
    const bool linked = getBoolOr(op, "linked", true);
    const double bpm = docBpm(doc);
    const Ordered original = clips[*idx];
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
    workingClips[*idx] = *trimmedPrimary;

    std::unordered_set<std::string> touchedIds{clipId};
    std::unordered_set<std::string> touchedTracks{getStringOr(original, "trackId")};

    if (isGroupClip(original)) {
        const auto descendants = groupDescendantIds(clips, clipId);
        const double gStart = clipStartMs(*trimmedPrimary);
        const double gEnd = clipEndMs(*trimmedPrimary);
        for (std::size_t i = 0; i < workingClips.size(); ++i) {
            const std::string cid = getStringOr(workingClips[i], "id");
            if (i == *idx || descendants.find(cid) == descendants.end()) {
                continue;
            }
            Ordered child = workingClips[i];
            std::string childErr;
            if (clipStartMs(child) < gStart) {
                auto t = trimSingleClip(child, "start", clipStartMs(child) - gStart, std::nullopt, bpm, childErr);
                if (t.has_value()) {
                    child = std::move(*t);
                }
            }
            if (clipEndMs(child) > gEnd) {
                auto t = trimSingleClip(child, "end", gEnd - clipEndMs(child), std::nullopt, bpm, childErr);
                if (t.has_value()) {
                    child = std::move(*t);
                }
            }
            workingClips[i] = std::move(child);
            touchedIds.insert(cid);
        }
    } else if (!linkId.empty()) {
        for (std::size_t i = 0; i < workingClips.size(); ++i) {
            if (i == *idx) {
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
    if (!readOptionalUniqueSet(op, "untargetedTrackIds", untargeted)) {
        return makeOpError("invalid_argument", "splitClips.untargetedTrackIds must be unique non-empty strings");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const std::vector<std::string> allIds = collectRowIds(clips);
    std::unordered_set<std::string> targets;

    if (scope == "clip") {
        if (hasKey(op, "selectedIds") || !hasKey(op, "clipId") || !isNonEmptyString(op.at("clipId"))) {
            return makeOpError("invalid_argument", "splitClips scope='clip' requires clipId and forbids selectedIds");
        }
        const auto resolved = resolveIdInList(op.at("clipId").get<std::string>(), allIds);
        if (!resolved.has_value()) {
            return makeOpError("not_found", "Clip not found for splitClips");
        }
        targets.insert(*resolved);
    } else if (scope == "selection") {
        if (hasKey(op, "clipId") || !hasKey(op, "selectedIds")) {
            return makeOpError("invalid_argument", "splitClips scope='selection' requires selectedIds and forbids clipId");
        }
        std::vector<std::string> sel;
        if (!readUniqueStringArray(op.at("selectedIds"), sel, false)) {
            return makeOpError("invalid_argument", "splitClips.selectedIds must be non-empty unique strings");
        }
        for (const auto& s : sel) {
            if (auto r = resolveIdInList(s, allIds)) {
                targets.insert(*r);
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
            if (splitCount == 0U) {
                mint.idMap[cid + ".right"] = rightId;
            }
            ++splitCount;
            auto [left, right] = splitSingleClip(c, atMs, bpm, crossing, std::move(rightId));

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
    if (!readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "syncLockOffTrackIds must be unique non-empty strings");
    }
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr)) {
        return makeOpError("invalid_argument", selErr);
    }

    const bool linked = getBoolOr(op, "linked", true);
    Ordered& clips = ensureArrayField(doc, "clips");

    std::vector<std::string> roots;
    for (const auto& sid : selectedIds) {
        const auto idx = findClipIndex(clips, sid);
        if (idx.has_value() && !isClipLocked(doc, clips[*idx])) {
            roots.push_back(getStringOr(clips[*idx], "id"));
        }
    }
    if (roots.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const auto toRemove = expandMoveUnitIds(clips, roots, linked);
    struct Span {
        double startMs;
        double endMs;
    };
    std::vector<Span> removedSpans;
    std::unordered_set<std::string> affectedTracks;
    Ordered remaining = Ordered::array();

    for (const auto& c : clips) {
        const std::string cid = getStringOr(c, "id");
        if (toRemove.find(cid) != toRemove.end() && !isClipLocked(doc, c)) {
            removedSpans.push_back({clipStartMs(c), clipEndMs(c)});
            affectedTracks.insert(getStringOr(c, "trackId"));
        } else {
            remaining.push_back(c);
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
    if (!readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "syncLockOffTrackIds must be unique non-empty strings");
    }
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr)) {
        return makeOpError("invalid_argument", selErr);
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    std::unordered_set<std::string> moved(selectedIds.begin(), selectedIds.end());
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    Ordered next = resolveDropOnClips(doc, clips, moved, mode, syncLockOff, mint);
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    if (isClipLocked(doc, clips[*idx]) || isGroupClip(clips[*idx])) {
        return makeOpError("conflict", "Clip cannot be rolled");
    }

    const double deltaMs = deltaVal->get<double>();
    if (deltaMs == 0.0) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const Ordered& primary = clips[*idx];
    const std::string tid = getStringOr(primary, "trackId");
    const double cutTime = (edge == "start") ? clipStartMs(primary) : clipEndMs(primary);

    std::optional<std::size_t> neighbourIdx;
    for (std::size_t i = 0; i < clips.size(); ++i) {
        if (i == *idx || getStringOr(clips[i], "trackId") != tid ||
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

    clips[*idx] = std::move(*nextPrimary);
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }

    const bool linked = getBoolOr(op, "linked", true);
    const std::string primaryId = getStringOr(clips[*idx], "id");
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

    const double primarySpeed = sourceRate(clips[*idx]);
    const double minRatio = primarySpeed / kRateStretchMaxSpeed;
    const double ratioCap = std::min(maxRatio, primarySpeed / kRateStretchMinSpeed);
    const double wantedRatio = durVal->get<double>() / std::max(1e-9, clipDurationMs(clips[*idx]));
    const double ratio = std::min(ratioCap, std::max(minRatio, wantedRatio));
    if (std::abs(ratio - 1.0) < 1e-9) {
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
        m["speedMultiplier"] = newSpeed;
        m["durationMs"] = nextDur;
        if (edge == "start") {
            m["startMs"] = std::max(0.0, oldStart + oldDur - nextDur);
        }
        if (getBoolOr(m, "speedBaked", false)) {
            m["speedBaked"] = false;
        }
        if (hasKey(m, "loopLengthMs") && isPositiveNumber(m.at("loopLengthMs"))) {
            m["loopLengthMs"] = m.at("loopLengthMs").get<double>() * ratio;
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }

    const bool linked = getBoolOr(op, "linked", true);
    const std::string primaryId = getStringOr(clips[*idx], "id");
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }

    const double sourceDelta = deltaVal->get<double>();
    if (sourceDelta == 0.0) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    const bool linked = getBoolOr(op, "linked", true);
    const auto memberIds = expandMoveUnitIds(clips, {getStringOr(clips[*idx], "id")}, linked);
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
    if (!readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "syncLockOffTrackIds must be unique non-empty strings");
    }

    const Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto trackIdx = findTrackIndex(tracks, rawTrackId);
    if (!trackIdx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawTrackId);
    }
    const std::string trackId = getStringOr(tracks[*trackIdx], "id");
    if (getBoolOr(tracks[*trackIdx], "locked", false)) {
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
    if (!readOptionalUniqueSet(op, "untargetedTrackIds", untargeted) ||
        !readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff) ||
        !readOptionalUniqueSet(op, "joinFadeTrackIds", joinFadeTracks)) {
        return makeOpError("invalid_argument", "removeRange track ID arrays must contain unique non-empty strings");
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
        auto pieces = clearClipWindow(c, startMs, endMs, bpm, mint);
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
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr)) {
        return makeOpError("invalid_argument", selErr);
    }
    Ordered& clips = ensureArrayField(doc, "clips");

    std::vector<std::size_t> memberIndices;
    double minStart = std::numeric_limits<double>::infinity();
    double maxEnd = 0.0;
    std::string firstTrackId;

    for (const auto& sid : selectedIds) {
        const auto idx = findClipIndex(clips, sid);
        if (!idx.has_value()) {
            return makeOpError("not_found", "Clip not found: " + sid);
        }
        if (isClipLocked(doc, clips[*idx])) {
            return makeOpError("conflict", "Cannot group locked clip");
        }
        memberIndices.push_back(*idx);
        minStart = std::min(minStart, clipStartMs(clips[*idx]));
        maxEnd = std::max(maxEnd, clipEndMs(clips[*idx]));
        if (firstTrackId.empty()) {
            firstTrackId = getStringOr(clips[*idx], "trackId");
        }
    }

    if (memberIndices.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    const std::string groupId = mint.nextId("group");

    for (const auto idx : memberIndices) {
        clips[idx]["parentId"] = groupId;
    }

    Ordered groupClip = Ordered::object();
    groupClip["id"] = groupId;
    groupClip["trackId"] = firstTrackId;
    groupClip["name"] = "Group";
    groupClip["mediaType"] = "group";
    groupClip["startMs"] = minStart;
    groupClip["durationMs"] = std::max(0.0, maxEnd - minStart);
    groupClip["versions"] = Ordered::array();
    clips.push_back(std::move(groupClip));

    return OpExecResult{true, true, {}, {}, std::move(mint.idMap)};
}

OpExecResult opUngroupClips(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr)) {
        return makeOpError("invalid_argument", selErr);
    }
    Ordered& clips = ensureArrayField(doc, "clips");

    std::unordered_set<std::string> groupIds;
    for (const auto& sid : selectedIds) {
        const auto idx = findClipIndex(clips, sid);
        if (!idx.has_value()) {
            continue;
        }
        if (isGroupClip(clips[*idx]) && !isClipLocked(doc, clips[*idx])) {
            groupIds.insert(getStringOr(clips[*idx], "id"));
        } else {
            const std::string pid = getStringOr(clips[*idx], "parentId");
            if (!pid.empty()) {
                groupIds.insert(pid);
            }
        }
    }
    if (groupIds.empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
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
        if (!idx.has_value()) {
            return makeOpError("not_found", "Clip not found: " + rid);
        }
        indices.push_back(*idx);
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
        if (idx.has_value() && hasKey(clips[*idx], "linkId")) {
            clips[*idx].erase("linkId");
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
        std::int64_t idxInt = 0;
        if (!isSignedInt(*idxVal, idxInt) || idxInt < 0) {
            return makeOpError("invalid_argument", "createTrack.atIndex must be a non-negative integer");
        }
        atIndex = static_cast<std::size_t>(idxInt);
    }

    Ordered& tracks = ensureArrayField(doc, "tracks");
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::string trackId;
    if (const Ordered* explicitId = findField(op, "trackId")) {
        if (!isNonEmptyString(*explicitId)) {
            return makeOpError("invalid_argument", "createTrack.trackId must be a non-empty string");
        }
        trackId = explicitId->get<std::string>();
        for (const auto& t : tracks) {
            if (getStringOr(t, "id") == trackId) {
                return makeOpError("conflict", "Track ID already exists: " + trackId);
            }
        }
        mint.idMap["track"] = trackId;
    } else {
        trackId = mint.nextId("track");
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }
    const auto existing = tracks[*idx].find(prop);
    if (existing != tracks[*idx].end() && *existing == *val) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    tracks[*idx][prop] = *val;
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opDuplicateTrack(Ordered& doc, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex) {
    const std::string rawId = getStringOr(op, "trackId");
    if (rawId.empty()) {
        return makeOpError("invalid_argument", "duplicateTrack requires trackId");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    const Ordered& sourceTrack = tracks[*idx];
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
        if (i == *idx) {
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }
    const std::string trackId = getStringOr(tracks[*idx], "id");

    Ordered nextTracks = Ordered::array();
    for (std::size_t i = 0; i < tracks.size(); ++i) {
        if (i != *idx) {
            nextTracks.push_back(tracks[i]);
        }
    }
    reindexTracks(nextTracks);
    tracks = std::move(nextTracks);

    Ordered& clips = ensureArrayField(doc, "clips");
    Ordered nextClips = Ordered::array();
    for (const auto& c : clips) {
        if (getStringOr(c, "trackId") != trackId) {
            nextClips.push_back(c);
        }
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

    const std::string clipId = mint.nextId("clip");
    Ordered clip = Ordered::object();
    clip["id"] = clipId;
    clip["trackId"] = targetTrackId;
    clip["name"] = text.empty() ? "Text" : text;
    clip["mediaType"] = "text";
    clip["startMs"] = atVal->get<double>();
    clip["durationMs"] = durationMs;
    clip["text"] = text;
    clip["versions"] = Ordered::array();

    Ordered& clips = ensureArrayField(doc, "clips");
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
        if (!idx.has_value()) {
            return makeOpError("not_found", "Track not found in reorderTracks: " + rawId);
        }
        const std::string cid = getStringOr(tracks[*idx], "id");
        if (!seen.insert(cid).second) {
            return makeOpError("invalid_argument", "Duplicate track ID in reorderTracks");
        }
        nextTracks.push_back(tracks[*idx]);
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    if (isClipLocked(doc, clips[*idx])) {
        return makeOpError("conflict", "Clip is locked");
    }

    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    if (isClipLocked(doc, clips[*idx])) {
        return makeOpError("conflict", "Clip is locked");
    }

    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    if (isClipLocked(doc, clips[*idx])) {
        return makeOpError("conflict", "Clip is locked");
    }
    if (!hasKey(clips[*idx], "transitionIn")) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    clips[*idx].erase("transitionIn");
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
        if (!idx.has_value()) {
            return makeOpError("not_found", "Clip not found: " + rid);
        }
        Ordered& clip = clips[*idx];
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
        if (fi + fo > span) {
            const double half = span / 2.0;
            fi = std::min(fi, half);
            fo = std::min(fo, half);
        }
        if (inVal != nullptr || outVal == nullptr) {
            if (fi > 0.0) {
                clip["fadeInMs"] = fi;
            } else {
                clip.erase("fadeInMs");
            }
        }
        if (outVal != nullptr || inVal == nullptr) {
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
        if (!idx.has_value()) {
            return makeOpError("not_found", "Clip not found: " + rid);
        }
        Ordered& clip = clips[*idx];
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
        if (!idx.has_value()) {
            return makeOpError("not_found", "Clip not found: " + rid);
        }
        if (getStringOr(clips[*idx], "mediaType") == "audio" && !isClipLocked(doc, clips[*idx])) {
            chosen.insert(getStringOr(clips[*idx], "id"));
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

OpExecResult opFrameHoldAdd(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    std::vector<std::string> clipIds;
    const Ordered* atVal = findField(op, "atMs");
    if (!hasKey(op, "clipIds") || !readUniqueStringArray(op.at("clipIds"), clipIds, false) ||
        atVal == nullptr || !isNonNegativeNumber(*atVal)) {
        return makeOpError("invalid_argument", "frameHold.add requires non-empty unique clipIds and non-negative atMs");
    }
    const double atMs = atVal->get<double>();
    Ordered& clips = ensureArrayField(doc, "clips");
    bool changed = false;

    for (const auto& rid : clipIds) {
        const auto idx = findClipIndex(clips, rid);
        if (!idx.has_value()) {
            return makeOpError("not_found", "Clip not found: " + rid);
        }
        Ordered& c = clips[*idx];
        if (isClipLocked(doc, c)) {
            continue;
        }
        const double localMs = std::clamp(atMs - clipStartMs(c), 0.0, clipDurationMs(c));
        const double srcMs = getDoubleOr(c, "inPointMs", 0.0) + localMs * sourceRate(c);
        Ordered tr = makeHoldTimeRemap(srcMs, "playhead");
        if (!hasKey(c, "timeRemap") || c.at("timeRemap") != tr) {
            c["timeRemap"] = std::move(tr);
            changed = true;
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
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
    if (!readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "syncLockOffTrackIds must be unique non-empty strings");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    if (isClipLocked(doc, clips[*idx]) || isGroupClip(clips[*idx])) {
        return makeOpError("conflict", "Clip cannot insert frame hold segment");
    }

    const Ordered target = clips[*idx];
    const double atMs = atVal->get<double>();
    const double holdDur = durVal->get<double>();
    const double cs = clipStartMs(target);
    const double ce = clipEndMs(target);
    if (atMs < cs || atMs > ce) {
        return makeOpError("invalid_argument", "frameHold.insertSegment atMs must lie within clip bounds");
    }

    const double bpm = docBpm(doc);
    const std::string targetTrackId = getStringOr(target, "trackId");
    const double holdSrcMs = getDoubleOr(target, "inPointMs", 0.0) + (atMs - cs) * sourceRate(target);
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};

    const std::string holdId = mint.nextId("holdClip");
    Ordered holdClip = target;
    holdClip["id"] = holdId;
    holdClip["startMs"] = atMs;
    holdClip["durationMs"] = holdDur;
    holdClip["timeRemap"] = makeHoldTimeRemap(holdSrcMs, "playhead");
    holdClip.erase("transitionIn");
    holdClip.erase("linkId");

    const auto lockedTracks = lockedTrackIdSet(doc);
    Ordered nextClips = Ordered::array();
    for (std::size_t i = 0; i < clips.size(); ++i) {
        if (i == *idx) {
            if (atMs > cs && atMs < ce) {
                std::string rightId = mint.nextId("rightClip");
                auto [left, right] = splitSingleClip(target, atMs, bpm, "shorten", std::move(rightId));
                right["startMs"] = atMs + holdDur;
                nextClips.push_back(std::move(left));
                nextClips.push_back(std::move(holdClip));
                nextClips.push_back(std::move(right));
            } else if (atMs <= cs) {
                Ordered shifted = target;
                shifted["startMs"] = cs + holdDur;
                nextClips.push_back(std::move(holdClip));
                nextClips.push_back(std::move(shifted));
            } else {
                nextClips.push_back(target);
                nextClips.push_back(std::move(holdClip));
            }
            continue;
        }
        Ordered other = clips[i];
        const std::string tid = getStringOr(other, "trackId");
        const bool locked = getBoolOr(other, "locked", false) || lockedTracks.find(tid) != lockedTracks.end();
        const bool synced = (tid == targetTrackId) || (syncLockOff.find(tid) == syncLockOff.end());
        if (!locked && synced && clipStartMs(other) >= atMs - kTouchMs) {
            other["startMs"] = clipStartMs(other) + holdDur;
        }
        nextClips.push_back(std::move(other));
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

    Ordered& clips = ensureArrayField(doc, "clips");
    bool changed = false;
    for (const auto& rid : clipIds) {
        const auto idx = findClipIndex(clips, rid);
        if (!idx.has_value()) {
            return makeOpError("not_found", "Clip not found: " + rid);
        }
        Ordered& c = clips[*idx];
        if (isClipLocked(doc, c)) {
            continue;
        }
        if (!enabled) {
            if (hasKey(c, "timeRemap")) {
                c.erase("timeRemap");
                changed = true;
            }
            continue;
        }
        const double inMs = getDoubleOr(c, "inPointMs", 0.0);
        const double rate = sourceRate(c);
        double srcMs = inMs;
        if (holdOn == "out") {
            srcMs = hasKey(c, "outPointMs") ? getDoubleOr(c, "outPointMs", inMs) : inMs + clipDurationMs(c) * rate;
        } else if (holdOn == "playhead") {
            const double local = std::clamp(playheadVal->get<double>() - clipStartMs(c), 0.0, clipDurationMs(c));
            srcMs = inMs + local * rate;
        } else if (holdOn == "sequenceTime") {
            const double local = std::clamp(timeVal->get<double>() - clipStartMs(c), 0.0, clipDurationMs(c));
            srcMs = inMs + local * rate;
        } else if (holdOn == "sourceTime") {
            srcMs = std::max(0.0, timeVal->get<double>());
        }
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
        for (const auto& m : markers) {
            if (getStringOr(m, "id") == id) {
                return makeOpError("conflict", "Marker ID already exists: " + id);
            }
        }
        mint.idMap["marker"] = id;
    } else {
        id = mint.nextId("marker");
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
        const auto resolved = resolveIdInList(rid, allIds);
        if (!resolved.has_value()) {
            return makeOpError("not_found", "Marker not found: " + rid);
        }
        targetIds.insert(*resolved);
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
        if (auto resolved = resolveIdInList(rid, allIds)) {
            removeIds.insert(*resolved);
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }
    if (getStringOr(tracks[*idx], "automationMode") == mode) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    tracks[*idx]["automationMode"] = mode;
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opWriteTrackAutomationPass(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }

    Ordered& track = tracks[*idx];
    Ordered& lanes = ensureArrayField(track, "automation");

    std::optional<std::size_t> laneIdx;
    for (std::size_t i = 0; i < lanes.size(); ++i) {
        if (!lanes[i].is_object()) {
            continue;
        }
        const bool sameTarget = hasKey(lanes[i], "target") && lanes[i].at("target") == resolvedTarget;
        const bool sameParam = !hasKey(lanes[i], "target") && getStringOr(lanes[i], "param") == param;
        if (sameTarget || sameParam) {
            laneIdx = i;
            break;
        }
    }

    Ordered lane = laneIdx.has_value() ? lanes[*laneIdx] : Ordered::object();
    if (!laneIdx.has_value()) {
        lane["param"] = param;
        lane["target"] = resolvedTarget;
        lane["points"] = Ordered::array();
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
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opSetTrackAutomation(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "trackId");
    const Ordered* lanesVal = findField(op, "automation");
    if (rawId.empty() || lanesVal == nullptr || !lanesVal->is_array()) {
        return makeOpError("invalid_argument", "setTrackAutomation requires trackId and automation array");
    }
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }
    if (hasKey(tracks[*idx], "automation") && tracks[*idx].at("automation") == *lanesVal) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    tracks[*idx]["automation"] = *lanesVal;
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

// ── 8. Keyframe Handlers (13) ───────────────────────────────────────────────

std::optional<std::size_t> findKeyframeLane(Ordered& animations, std::string_view row) {
    if (!animations.is_array()) {
        return std::nullopt;
    }
    for (std::size_t i = 0; i < animations.size(); ++i) {
        if (animations[i].is_object() && getStringOr(animations[i], "property") == row) {
            return i;
        }
    }
    return std::nullopt;
}

void sortLaneKeyframes(Ordered& kfs) {
    if (!kfs.is_array()) {
        return;
    }
    std::vector<Ordered> vec(kfs.begin(), kfs.end());
    std::stable_sort(vec.begin(), vec.end(), [](const Ordered& a, const Ordered& b) {
        return getDoubleOr(a, "timeMs", 0.0) < getDoubleOr(b, "timeMs", 0.0);
    });
    kfs = Ordered::array();
    for (auto& k : vec) {
        kfs.push_back(std::move(k));
    }
}

void upsertLaneKeyframe(Ordered& clip, std::string_view row, double timeMs, double value) {
    Ordered& anims = ensureArrayField(clip, "animations");
    auto laneIdx = findKeyframeLane(anims, row);
    if (!laneIdx.has_value()) {
        Ordered lane = Ordered::object();
        lane["property"] = std::string(row);
        lane["keyframes"] = Ordered::array();
        anims.push_back(std::move(lane));
        laneIdx = anims.size() - 1U;
    }
    Ordered& kfs = ensureArrayField(anims[*laneIdx], "keyframes");
    for (auto& kf : kfs) {
        if (std::abs(getDoubleOr(kf, "timeMs", -1.0) - timeMs) <= 1e-6) {
            kf["value"] = value;
            return;
        }
    }
    Ordered kf = Ordered::object();
    kf["timeMs"] = timeMs;
    kf["value"] = value;
    kfs.push_back(std::move(kf));
    sortLaneKeyframes(kfs);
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

OpExecResult opKeyframesInput(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    const Ordered before = clip;
    const std::string prop = row + "." + std::to_string(inputIdx);
    upsertLaneKeyframe(clip, prop, hasAtMs ? atMs : 0.0, val->get<double>());
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesField(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    const Ordered before = clip;
    if (hasAtMs) {
        upsertLaneKeyframe(clip, field, atMs, val->get<double>());
    } else {
        clip[field] = *val;
    }
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesStopwatch(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string row = getStringOr(op, "row");
    double atMs = 0.0;
    bool hasAtMs = false;
    if (rawId.empty() || row.empty() || !checkOptionalAtMs(op, atMs, hasAtMs)) {
        return makeOpError("invalid_argument", "keyframes.stopwatch requires clipId and row");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    Ordered& anims = ensureArrayField(clip, "animations");
    const auto laneIdx = findKeyframeLane(anims, row);
    if (laneIdx.has_value()) {
        Ordered next = Ordered::array();
        for (std::size_t i = 0; i < anims.size(); ++i) {
            if (i != *laneIdx) {
                next.push_back(anims[i]);
            }
        }
        anims = std::move(next);
        return OpExecResult{true, true, {}, {}, Ordered::object()};
    }
    const double initialVal = getDoubleOr(clip, row, 0.0);
    upsertLaneKeyframe(clip, row, hasAtMs ? atMs : 0.0, initialVal);
    return OpExecResult{true, true, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesToggle(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const std::string row = getStringOr(op, "row");
    double atMs = 0.0;
    bool hasAtMs = false;
    if (rawId.empty() || row.empty() || !checkOptionalAtMs(op, atMs, hasAtMs)) {
        return makeOpError("invalid_argument", "keyframes.toggle requires clipId and row");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    const double t = hasAtMs ? atMs : 0.0;
    Ordered& anims = ensureArrayField(clip, "animations");
    const auto laneIdx = findKeyframeLane(anims, row);
    if (laneIdx.has_value() && hasKey(anims[*laneIdx], "keyframes") && anims[*laneIdx]["keyframes"].is_array()) {
        Ordered& kfs = anims[*laneIdx]["keyframes"];
        Ordered nextKfs = Ordered::array();
        bool removed = false;
        for (const auto& kf : kfs) {
            if (std::abs(getDoubleOr(kf, "timeMs", -1.0) - t) <= 1e-6) {
                removed = true;
            } else {
                nextKfs.push_back(kf);
            }
        }
        if (removed) {
            kfs = std::move(nextKfs);
            return OpExecResult{true, true, {}, {}, Ordered::object()};
        }
    }
    upsertLaneKeyframe(clip, row, t, getDoubleOr(clip, row, 0.0));
    return OpExecResult{true, true, {}, {}, Ordered::object()};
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    if (!hasKey(clip, "animations") || !clip["animations"].is_array()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    Ordered& anims = clip["animations"];
    const auto laneIdx = findKeyframeLane(anims, row);
    if (!laneIdx.has_value()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    if (!hasAtMs) {
        Ordered next = Ordered::array();
        for (std::size_t i = 0; i < anims.size(); ++i) {
            if (i != *laneIdx) {
                next.push_back(anims[i]);
            }
        }
        anims = std::move(next);
        return OpExecResult{true, true, {}, {}, Ordered::object()};
    }
    Ordered& kfs = ensureArrayField(anims[*laneIdx], "keyframes");
    Ordered nextKfs = Ordered::array();
    for (const auto& kf : kfs) {
        if (std::abs(getDoubleOr(kf, "timeMs", -1.0) - atMs) > 1e-6) {
            nextKfs.push_back(kf);
        }
    }
    const bool changed = (nextKfs.size() != kfs.size());
    if (changed) {
        kfs = std::move(nextKfs);
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesKey(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    std::vector<std::string> rows;
    const Ordered* atVal = findField(op, "atMs");
    if (rawId.empty() || !hasKey(op, "rows") || !readUniqueStringArray(op.at("rows"), rows, false) ||
        atVal == nullptr || !isNonNegativeNumber(*atVal)) {
        return makeOpError("invalid_argument", "keyframes.key requires clipId, non-empty unique rows, non-negative atMs");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    const Ordered before = clip;
    for (const auto& r : rows) {
        upsertLaneKeyframe(clip, r, atVal->get<double>(), getDoubleOr(clip, r, 0.0));
    }
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    if (!hasKey(clip, "animations") || !clip["animations"].is_array()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    const double fromMs = fromVal->get<double>();
    const double toMs = toVal->get<double>();
    bool changed = false;
    for (auto& lane : clip["animations"]) {
        if (!lane.is_object() || (!rowFilter.empty() && getStringOr(lane, "property") != rowFilter)) {
            continue;
        }
        if (!hasKey(lane, "keyframes") || !lane["keyframes"].is_array()) {
            continue;
        }
        bool laneChanged = false;
        for (auto& kf : lane["keyframes"]) {
            if (std::abs(getDoubleOr(kf, "timeMs", -1.0) - fromMs) <= 1e-6) {
                kf["timeMs"] = toMs;
                laneChanged = true;
                changed = true;
            }
        }
        if (laneChanged) {
            sortLaneKeyframes(lane["keyframes"]);
        }
    }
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    if (!hasKey(clip, "animations") || !clip["animations"].is_array()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    const double atMs = atVal->get<double>();
    bool changed = false;
    for (auto& lane : clip["animations"]) {
        if (!lane.is_object() || (!rowFilter.empty() && getStringOr(lane, "property") != rowFilter)) {
            continue;
        }
        if (!hasKey(lane, "keyframes") || !lane["keyframes"].is_array()) {
            continue;
        }
        for (auto& kf : lane["keyframes"]) {
            if (std::abs(getDoubleOr(kf, "timeMs", -1.0) - atMs) <= 1e-6 &&
                getStringOr(kf, "easing") != easing) {
                kf["easing"] = easing;
                changed = true;
            }
        }
    }
    return OpExecResult{true, changed, {}, {}, Ordered::object()};
}

OpExecResult opKeyframesAnimations(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const std::string rawId = getStringOr(op, "clipId");
    const Ordered* animsVal = findField(op, "animations");
    if (rawId.empty() || animsVal == nullptr || (!animsVal->is_null() && !animsVal->is_array())) {
        return makeOpError("invalid_argument", "keyframes.animations requires clipId and animations (array or null)");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    if (!hasKey(clip, "animations") || !clip["animations"].is_array()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    const double delta = deltaVal->get<double>();
    bool changed = false;
    for (const auto& k : *keysVal) {
        if (!k.is_object()) {
            continue;
        }
        const std::string row = hasKey(k, "row") ? getStringOr(k, "row") : getStringOr(k, "property");
        const double t = getDoubleOr(k, "timeMs", getDoubleOr(k, "atMs", -1.0));
        for (auto& lane : clip["animations"]) {
            if (!lane.is_object() || (!row.empty() && getStringOr(lane, "property") != row) ||
                !hasKey(lane, "keyframes") || !lane["keyframes"].is_array()) {
                continue;
            }
            bool laneChanged = false;
            for (auto& kf : lane["keyframes"]) {
                if (std::abs(getDoubleOr(kf, "timeMs", -1.0) - t) <= 1e-6) {
                    kf["timeMs"] = std::max(0.0, t + delta);
                    laneChanged = true;
                    changed = true;
                }
            }
            if (laneChanged) {
                sortLaneKeyframes(lane["keyframes"]);
            }
        }
    }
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    if (!hasKey(clip, "animations") || !clip["animations"].is_array()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    bool changed = false;
    for (const auto& k : *keysVal) {
        if (!k.is_object()) {
            continue;
        }
        const std::string row = hasKey(k, "row") ? getStringOr(k, "row") : getStringOr(k, "property");
        const double t = getDoubleOr(k, "timeMs", getDoubleOr(k, "atMs", -1.0));
        for (auto& lane : clip["animations"]) {
            if (!lane.is_object() || (!row.empty() && getStringOr(lane, "property") != row) ||
                !hasKey(lane, "keyframes") || !lane["keyframes"].is_array()) {
                continue;
            }
            for (auto& kf : lane["keyframes"]) {
                if (std::abs(getDoubleOr(kf, "timeMs", -1.0) - t) <= 1e-6 &&
                    getStringOr(kf, "easing") != easing) {
                    kf["easing"] = easing;
                    changed = true;
                }
            }
        }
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    if (!hasKey(clip, "animations") || !clip["animations"].is_array()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }
    bool changed = false;
    for (const auto& k : *keysVal) {
        if (!k.is_object()) {
            continue;
        }
        const std::string row = hasKey(k, "row") ? getStringOr(k, "row") : getStringOr(k, "property");
        const double t = getDoubleOr(k, "timeMs", getDoubleOr(k, "atMs", -1.0));
        for (auto& lane : clip["animations"]) {
            if (!lane.is_object() || (!row.empty() && getStringOr(lane, "property") != row) ||
                !hasKey(lane, "keyframes") || !lane["keyframes"].is_array()) {
                continue;
            }
            Ordered& kfs = lane["keyframes"];
            Ordered nextKfs = Ordered::array();
            for (const auto& kf : kfs) {
                if (std::abs(getDoubleOr(kf, "timeMs", -1.0) - t) <= 1e-6) {
                    changed = true;
                } else {
                    nextKfs.push_back(kf);
                }
            }
            kfs = std::move(nextKfs);
        }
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered nextNotes = *notesVal;
    sortMidiNotes(nextNotes);
    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered nextNotes = *notesVal;
    sortMidiNotes(nextNotes);
    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }

    if (notesVal != nullptr) {
        if (!notesVal->is_array() || idsVal != nullptr || dtVal != nullptr || dpVal != nullptr) {
            return makeOpError("invalid_argument", "midi.moveNotes with notes forbids noteIds, deltaTick, deltaPitch");
        }
        Ordered nextNotes = *notesVal;
        sortMidiNotes(nextNotes);
        Ordered& clip = clips[*idx];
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

    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }

    if (notesVal != nullptr) {
        if (!notesVal->is_array() || idsVal != nullptr || dtVal != nullptr || minVal != nullptr) {
            return makeOpError("invalid_argument", "midi.resizeNotes with notes forbids noteIds, deltaTick, minTick");
        }
        Ordered nextNotes = *notesVal;
        sortMidiNotes(nextNotes);
        Ordered& clip = clips[*idx];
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

    Ordered& clip = clips[*idx];
    Ordered& notes = ensureArrayField(clip, "notes");
    std::unordered_set<std::string> targetSet(noteIds.begin(), noteIds.end());
    const double dt = dtVal->get<double>();
    const double minTick = minVal->get<double>();
    const Ordered before = notes;
    for (auto& n : notes) {
        if (targetSet.find(getStringOr(n, "id")) == targetSet.end()) {
            continue;
        }
        n["durationTicks"] = std::max(minTick, getDoubleOr(n, "durationTicks", minTick) + dt);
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    if (notesVal->empty()) {
        return OpExecResult{true, false, {}, {}, Ordered::object()};
    }

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }

    Ordered& clip = clips[*idx];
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
    std::unordered_set<std::string> syncLockOff;
    if (!readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "syncLockOffTrackIds must be unique non-empty strings");
    }

    std::unordered_set<std::string> seenSrcIds;
    double minStart = std::numeric_limits<double>::infinity();
    for (const auto& c : *clipsVal) {
        if (!c.is_object()) {
            return makeOpError("invalid_argument", "Clipboard clip must be an object");
        }
        const std::string id = getStringOr(c, "id");
        const std::string tid = getStringOr(c, "trackId");
        const Ordered* sVal = findField(c, "startMs");
        const Ordered* dVal = findField(c, "durationMs");
        if (id.empty() || !seenSrcIds.insert(id).second || tid.empty() ||
            sVal == nullptr || !isNonNegativeNumber(*sVal) ||
            dVal == nullptr || !isNonNegativeNumber(*dVal)) {
            return makeOpError("invalid_argument", "Clipboard clips must have unique id, trackId, non-negative startMs/durationMs");
        }
        minStart = std::min(minStart, sVal->get<double>());
    }

    const double shiftMs = atVal->get<double>() - minStart;
    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::unordered_map<std::string, std::string> idRemap;
    std::unordered_map<std::string, std::string> linkRemap;
    std::vector<Ordered> pasted;
    std::unordered_set<std::string> pastedIds;

    for (const auto& src : *clipsVal) {
        Ordered copy = src;
        const std::string oldId = getStringOr(src, "id");
        const std::string newId = mint.nextId(oldId);
        idRemap[oldId] = newId;
        pastedIds.insert(newId);
        copy["id"] = newId;
        copy["startMs"] = std::max(0.0, clipStartMs(src) + shiftMs);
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

    Ordered& clips = ensureArrayField(doc, "clips");
    Ordered combined = clips;
    for (auto& p : pasted) {
        combined.push_back(std::move(p));
    }
    clips = resolveDropOnClips(doc, combined, pastedIds, mode, syncLockOff, mint);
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
        if (!idx.has_value()) {
            return makeOpError("not_found", "Clip not found: " + sid);
        }
        Ordered& dst = clips[*idx];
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
                copyField(dst, g);
            }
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
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr)) {
        return makeOpError("invalid_argument", selErr);
    }
    const std::string mode = getStringOr(op, "mode", "overlap");
    if (mode != "overwrite" && mode != "insert" && mode != "overlap") {
        return makeOpError("invalid_argument", "duplicate.mode must be overwrite|insert|overlap");
    }
    std::unordered_set<std::string> syncLockOff;
    if (!readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "syncLockOffTrackIds must be unique non-empty strings");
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

    double shiftMs = maxEnd - minStart;
    if (withGap) {
        shiftMs = (maxEnd - minStart) * 2.0;
    } else if (const Ordered* offVal = findField(op, "offsetMs")) {
        if (!isFiniteNumber(*offVal)) {
            return makeOpError("invalid_argument", "duplicate.offsetMs must be finite");
        }
        shiftMs = offVal->get<double>();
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
        idRemap[oldId] = newId;
        copyIds.insert(newId);
        copy["id"] = newId;
        copy["startMs"] = std::max(0.0, clipStartMs(src) + shiftMs);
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
    clips = resolveDropOnClips(doc, combined, copyIds, mode, syncLockOff, mint);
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
    if (!readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "syncLockOffTrackIds must be unique non-empty strings");
    }
    std::string primaryId;
    std::vector<std::string> selectedIds;
    std::string selErr;
    if (!parseSelectionIds(doc, op, primaryId, selectedIds, selErr)) {
        return makeOpError("invalid_argument", selErr);
    }

    std::string toTrackId = getStringOr(op, "toTrackId");
    if (!toTrackId.empty()) {
        const Ordered& tracks = ensureArrayField(doc, "tracks");
        const auto tidx = findTrackIndex(tracks, toTrackId);
        if (!tidx.has_value()) {
            return makeOpError("not_found", "Target track not found: " + toTrackId);
        }
        if (getBoolOr(tracks[*tidx], "locked", false)) {
            return makeOpError("conflict", "Target track is locked");
        }
        toTrackId = getStringOr(tracks[*tidx], "id");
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
            sources.push_back(c);
            minStart = std::min(minStart, clipStartMs(c));
        }
    }
    if (sources.empty()) {
        return makeOpError("not_found", "Clip not found: " + primaryId);
    }
    const double appliedDelta = std::max(deltaVal->get<double>(), -minStart);

    MintContext mint{idSeed, batchOpIndex, 0, Ordered::object()};
    std::unordered_map<std::string, std::string> idRemap;
    std::unordered_map<std::string, std::string> linkRemap;
    std::vector<Ordered> copies;
    std::unordered_set<std::string> copyIds;

    for (const auto& src : sources) {
        Ordered copy = src;
        const std::string oldId = getStringOr(src, "id");
        const std::string newId = mint.nextId(oldId);
        idRemap[oldId] = newId;
        copyIds.insert(newId);
        copy["id"] = newId;
        copy["startMs"] = std::max(0.0, clipStartMs(src) + appliedDelta);
        if (oldId == primaryId && !toTrackId.empty()) {
            copy["trackId"] = toTrackId;
        }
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
    clips = resolveDropOnClips(doc, combined, copyIds, mode, syncLockOff, mint);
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    if (getStringOr(clip, "currentAssetId") != getStringOr(*expectedVal, "currentAssetId")) {
        return makeOpError("conflict", "Clip currentAssetId no longer matches expectedClip");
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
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
    const Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto tidx = findTrackIndex(tracks, rawTrackId);
    if (!tidx.has_value()) {
        return makeOpError("not_found", "Track not found for clip: " + rawTrackId);
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    Ordered copy = clipObj;
    copy["trackId"] = getStringOr(tracks[*tidx], "id");

    std::string clipId = getStringOr(copy, "id");
    if (clipId.empty()) {
        clipId = mint.nextId(mapKey);
        copy["id"] = clipId;
    } else {
        for (const auto& existing : clips) {
            if (getStringOr(existing, "id") == clipId) {
                return makeOpError("conflict", "Clip ID already exists: " + clipId);
            }
        }
        mint.idMap[std::string(mapKey)] = clipId;
    }
    if (!hasKey(copy, "versions")) {
        copy["versions"] = Ordered::array();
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
    if (hasKey(*patchVal, "id")) {
        return makeOpError("invalid_argument", "patchClip cannot change clip id");
    }
    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
    if (isClipLocked(doc, clip)) {
        return makeOpError("conflict", "Clip is locked");
    }
    const Ordered before = clip;
    for (const auto& [k, v] : patchVal->items()) {
        if (v.is_null()) {
            clip.erase(k);
        } else {
            clip[k] = v;
        }
    }
    return OpExecResult{true, clip != before, {}, {}, Ordered::object()};
}

OpExecResult opMergeClipsAt(Ordered& doc, const Ordered& op, std::string_view, std::uint64_t) {
    const Ordered* timeVal = findField(op, "timeMs");
    if (timeVal == nullptr || !isNonNegativeNumber(*timeVal)) {
        return makeOpError("invalid_argument", "mergeClipsAt requires non-negative timeMs");
    }
    const double timeMs = timeVal->get<double>();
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
            if (getStringOr(working[i], "trackId") != getStringOr(working[j], "trackId")) {
                continue;
            }
            if (std::abs(clipStartMs(working[j]) - timeMs) > kTouchMs) {
                continue;
            }
            if (getStringOr(working[i], "mediaType") != getStringOr(working[j], "mediaType") ||
                getStringOr(working[i], "currentAssetId") != getStringOr(working[j], "currentAssetId")) {
                continue;
            }
            working[i]["durationMs"] = clipDurationMs(working[i]) + clipDurationMs(working[j]);
            if (hasKey(working[j], "outPointMs")) {
                working[i]["outPointMs"] = working[j].at("outPointMs");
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
    if (!readOptionalUniqueSet(op, "syncLockOffTrackIds", syncLockOff)) {
        return makeOpError("invalid_argument", "syncLockOffTrackIds must be unique non-empty strings");
    }

    Ordered& clips = ensureArrayField(doc, "clips");
    const auto idx = findClipIndex(clips, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }

    const double newSpeed = speedVal->get<double>();
    const bool linked = getBoolOr(op, "linked", true);
    const bool ripple = getBoolOr(op, "ripple", false);
    const auto memberIds = expandMoveUnitIds(clips, {getStringOr(clips[*idx], "id")}, linked);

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

    const double primaryOldEnd = clipEndMs(clips[*idx]);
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
        m["speedMultiplier"] = newSpeed;
        m["durationMs"] = nextDur;
        if (getBoolOr(m, "speedBaked", false)) {
            m["speedBaked"] = false;
        }
        if (hasKey(m, "loopLengthMs") && isPositiveNumber(m.at("loopLengthMs"))) {
            m["loopLengthMs"] = (m.at("loopLengthMs").get<double>() * oldRate) / newSpeed;
            if (!activeLoopMs(m).has_value()) {
                m.erase("loopLengthMs");
            }
        }
        if (overflowMs > 0.0 && hasKey(m, "outPointMs") && !activeLoopMs(m).has_value()) {
            m["outPointMs"] = getDoubleOr(m, "inPointMs", 0.0) + nextDur * newSpeed;
        }
        retimeCaptionInPlace(m, 0.0, oldRate / newSpeed);
        affectedTracks.insert(getStringOr(m, "trackId"));
        if (i == *idx) {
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
                c["startMs"] = std::max(0.0, clipStartMs(c) + primaryDelta);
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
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
        if (!idx.has_value()) {
            return makeOpError("not_found", "Clip not found: " + rid);
        }
        Ordered& clip = clips[*idx];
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
    Ordered& tracks = ensureArrayField(doc, "tracks");
    const auto idx = findTrackIndex(tracks, rawId);
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }
    Ordered& track = tracks[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }
    Ordered& track = tracks[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }
    Ordered& track = tracks[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Track not found: " + rawId);
    }
    std::vector<Ordered> sorted(chordsVal->begin(), chordsVal->end());
    std::stable_sort(sorted.begin(), sorted.end(), [](const Ordered& a, const Ordered& b) {
        return getDoubleOr(a, "startTick", 0.0) < getDoubleOr(b, "startTick", 0.0);
    });
    Ordered nextChords = Ordered::array();
    for (auto& ch : sorted) {
        nextChords.push_back(std::move(ch));
    }
    Ordered& track = tracks[*idx];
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
    if (!idx.has_value()) {
        return makeOpError("not_found", "Clip not found: " + rawId);
    }
    Ordered& clip = clips[*idx];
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

constexpr CommandRegistry kDefaultRegistry(kDefaultCommands);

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
        if (at <= lastIndex || static_cast<std::size_t>(at) > working.size() ||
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

const CommandSpec* CommandRegistry::find(std::string_view opName) const noexcept {
    for (const auto& spec : specs_) {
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
        const Ordered parsed = Ordered::parse(trimmed);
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

    // 5. Metadata (all other keys)
    Ordered setObj = Ordered::object();
    Ordered unsetArr = Ordered::array();
    for (const auto& [k, v] : after.items()) {
        if (isTopLevelRowKey(k) && (k != "mediaTracks" || canDiffMt)) {
            continue;
        }
        const auto prevIt = before.find(k);
        if (prevIt == before.end() || *prevIt != v) {
            setObj[k] = v;
        }
    }
    for (const auto& [k, v] : before.items()) {
        if (isTopLevelRowKey(k) && (k != "mediaTracks" || canDiffMt)) {
            continue;
        }
        if (after.find(k) == after.end()) {
            unsetArr.push_back(k);
        }
    }
    if (wrapped) {
        for (const auto& [k, v] : afterRoot.items()) {
            if (k == "document") {
                continue;
            }
            const auto prevIt = beforeRoot.find(k);
            if (prevIt == beforeRoot.end() || *prevIt != v) {
                setObj[k] = v;
            }
        }
        for (const auto& [k, v] : beforeRoot.items()) {
            if (k == "document") {
                continue;
            }
            if (afterRoot.find(k) == afterRoot.end()) {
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

TimelineOpOutcome TimelineDocumentCore::init(std::string_view initialJson) {
    if (initialJson.empty()) {
        doc_ = makeDefaultDocument();
        wrapped_ = false;
        revision_ = 0;

        TimelineOpOutcome out;
        out.ok = true;
        out.changed = true;
        out.revision = revision_;
        out.domain = "global";
        out.document = doc_;
        out.delta = Ordered::object();
        out.inverseDelta = Ordered::object();
        out.idMap = Ordered::object();
        return out;
    }

    Ordered parsed = Ordered::parse(initialJson);
    if (!parsed.is_object()) {
        return makeOutcomeError("invalid_argument", "Initial timeline document must be a JSON object", revision_);
    }

    bool wrapped = false;
    if (!hasKey(parsed, "clips") && !hasKey(parsed, "tracks") &&
        hasKey(parsed, "document") && parsed.at("document").is_object()) {
        wrapped = true;
    }
    Ordered& inner = innerDocRef(parsed, wrapped);
    if (const Ordered* t = findField(inner, "tracks"); t != nullptr && !hasUniqueRowIds(*t)) {
        return makeOutcomeError("invalid_argument", "Timeline tracks must have unique non-empty IDs", revision_);
    }
    if (const Ordered* c = findField(inner, "clips"); c != nullptr && !hasUniqueRowIds(*c)) {
        return makeOutcomeError("invalid_argument", "Timeline clips must have unique non-empty IDs", revision_);
    }
    if (const Ordered* m = findField(inner, "markers"); m != nullptr && !hasUniqueRowIds(*m)) {
        return makeOutcomeError("invalid_argument", "Timeline markers must have unique non-empty IDs", revision_);
    }

    doc_ = std::move(parsed);
    wrapped_ = wrapped;
    revision_ = 0;

    TimelineOpOutcome out;
    out.ok = true;
    out.changed = true;
    out.revision = revision_;
    out.domain = "global";
    out.document = doc_;
    out.delta = Ordered::object();
    out.inverseDelta = Ordered::object();
    out.idMap = Ordered::object();
    return out;
}

TimelineOpOutcome TimelineDocumentCore::applyOp(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    const Ordered op = Ordered::parse(opJson);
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
    Ordered& inner = innerDocRef(working, wrapped_);
    OpExecResult res = spec->handler(inner, op, idSeed, batchOpIndex);
    if (!res.ok) {
        return makeOutcomeError(std::move(res.errorCode), std::move(res.errorMessage), revision_);
    }

    // Propagate envelope name if wrapped and op updated name.
    if (wrapped_ && (opName == "setTimelineMeta" || opName == "replaceTimeline") && hasKey(op, "name")) {
        working["name"] = op.at("name");
    }

    Ordered delta = Ordered::object();
    Ordered inverseDelta = Ordered::object();
    const bool netChanged = res.changed && (working != doc_);
    if (netChanged) {
        delta = computeDelta(doc_, working, wrapped_);
        inverseDelta = computeDelta(working, doc_, wrapped_);
        doc_ = std::move(working);
        ++revision_;
    }

    TimelineOpOutcome out;
    out.ok = true;
    out.changed = netChanged;
    out.revision = revision_;
    out.domain = std::string(domainToString(spec->domain));
    out.document = doc_;
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(res.idMap);
    return out;
}

TimelineOpOutcome TimelineDocumentCore::applyBatch(
    std::string_view opsJson,
    std::string_view idSeed) {
    const Ordered ops = Ordered::parse(opsJson);
    if (!ops.is_array()) {
        return makeOutcomeError("invalid_argument", "Timeline applyBatch requires a JSON array of ops", revision_);
    }
    if (ops.empty() || ops.size() > kMaxTimelineBatchOps) {
        return makeOutcomeError("invalid_argument", "Timeline applyBatch requires between 1 and 64 ops", revision_);
    }

    Ordered working = doc_;
    bool anyChanged = false;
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

        Ordered& inner = innerDocRef(working, wrapped_);
        OpExecResult res = spec->handler(inner, ops[i], idSeed, static_cast<std::uint64_t>(i));
        if (!res.ok) {
            return makeOutcomeError(std::move(res.errorCode), std::move(res.errorMessage), revision_, i);
        }
        if (wrapped_ && (opName == "setTimelineMeta" || opName == "replaceTimeline") && hasKey(ops[i], "name")) {
            working["name"] = ops[i].at("name");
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
    if (netChanged) {
        delta = computeDelta(doc_, working, wrapped_);
        inverseDelta = computeDelta(working, doc_, wrapped_);
        doc_ = std::move(working);
        ++revision_;
    }

    TimelineOpOutcome out;
    out.ok = true;
    out.changed = netChanged;
    out.revision = revision_;
    out.domain = std::string(domainToString(batchDomain.value_or(MutationDomain::Global)));
    out.document = doc_;
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(mergedIdMap);
    return out;
}

TimelineApplyDeltaOutcome TimelineDocumentCore::applyDelta(std::string_view deltaJson) {
    TimelineApplyDeltaOutcome out;
    const Ordered delta = Ordered::parse(deltaJson);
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
        out.document = doc_;
        out.inverseDelta = Ordered::object();
        return out;
    }
    if (getStringOr(delta, "kind") != "timeline") {
        out.errorCode = "invalid_argument";
        out.errorMessage = "Timeline delta requires kind == 'timeline'";
        out.revision = revision_;
        return out;
    }

    Ordered working = doc_;
    Ordered& inner = innerDocRef(working, wrapped_);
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

    // 5. Metadata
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
        if (setVal != nullptr) {
            for (const auto& [k, v] : setVal->items()) {
                if (k == "clips" || k == "tracks" || k == "markers") {
                    out.errorCode = "invalid_argument";
                    out.errorMessage = "metadata delta cannot set row arrays";
                    out.revision = revision_;
                    return out;
                }
                if (wrapped_ && (k == "id" || k == "projectId" || k == "name" ||
                                 k == "createdAt" || k == "updatedAt")) {
                    working[k] = v;
                } else {
                    inner[k] = v;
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
                if (k == "clips" || k == "tracks" || k == "markers") {
                    out.errorCode = "invalid_argument";
                    out.errorMessage = "metadata delta cannot unset row arrays";
                    out.revision = revision_;
                    return out;
                }
                if (wrapped_ && working.find(k) != working.end() && k != "document") {
                    working.erase(k);
                }
                inner.erase(k);
            }
        }
    }

    const bool changed = (working != doc_);
    Ordered inverseDelta = Ordered::object();
    if (changed) {
        inverseDelta = computeDelta(working, doc_, wrapped_);
        doc_ = std::move(working);
        ++revision_;
    }

    out.ok = true;
    out.changed = changed;
    out.revision = revision_;
    out.domain = std::string(domainToString(classifyDeltaDomain(delta)));
    out.document = doc_;
    out.inverseDelta = std::move(inverseDelta);
    return out;
}

std::string TimelineDocumentCore::getSnapshot(int indent) const {
    return savejson::stringify(doc_, indent);
}

} // namespace nodetool::document_cores::timeline
