#include <nodetool/protocol/rules.h>

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_set>
#include <utility>
#include <vector>

namespace nodetool::protocol::rules {
namespace {

const nlohmann::json* fieldPtr(const nlohmann::json& obj, std::string_view key) noexcept {
    // get_ptr and the map lookup do not throw, unlike json::find and the json iterator.
    const auto* object = obj.get_ptr<const nlohmann::json::object_t*>();
    if (object == nullptr) return nullptr;
    const auto it = object->find(key);
    if (it == object->end()) return nullptr;
    return &it->second;
}

std::optional<double> numField(const nlohmann::json& obj, std::string_view key) noexcept {
    const auto* p = fieldPtr(obj, key);
    if (!p) return std::nullopt;
    // get_ptr reports a wrong type as null. The unsigned check comes first,
    // because the signed accessor also answers for an unsigned value.
    if (const auto* u = p->get_ptr<const nlohmann::json::number_unsigned_t*>()) return static_cast<double>(*u);
    if (const auto* i = p->get_ptr<const nlohmann::json::number_integer_t*>()) return static_cast<double>(*i);
    if (const auto* d = p->get_ptr<const nlohmann::json::number_float_t*>()) return *d;
    return std::nullopt;
}

std::optional<std::string_view> strField(const nlohmann::json& obj, std::string_view key) noexcept {
    const auto* p = fieldPtr(obj, key);
    if (!p) return std::nullopt;
    const auto* s = p->get_ptr<const std::string*>();
    if (s == nullptr) return std::nullopt;
    return std::string_view(*s);
}

std::string formatNum(double value) {
    if (std::isfinite(value) && std::trunc(value) == value && std::abs(value) <= 9007199254740991.0) {
        return std::to_string(static_cast<std::int64_t>(value));
    }
    return nlohmann::json(value).dump();
}

// A JSON array, or nullptr for an absent or non-array field.
const nlohmann::json* arrayField(const nlohmann::json& obj, std::string_view key) noexcept {
    const auto* p = fieldPtr(obj, key);
    return (p != nullptr && p->is_array()) ? p : nullptr;
}

// JS truthiness of a parsed JSON value. An absent field is undefined, so false.
bool truthy(const nlohmann::json* p) noexcept {
    if (p == nullptr || p->is_null()) return false;
    if (const auto* b = p->get_ptr<const bool*>()) return *b;
    if (const auto* s = p->get_ptr<const std::string*>()) return !s->empty();
    if (const auto* i = p->get_ptr<const nlohmann::json::number_integer_t*>()) return *i != 0;
    if (const auto* u = p->get_ptr<const nlohmann::json::number_unsigned_t*>()) return *u != 0;
    // NaN is falsy, as in JavaScript.
    if (const auto* f = p->get_ptr<const nlohmann::json::number_float_t*>()) return !std::isnan(*f) && *f != 0.0;
    return true;
}

// The `id`-like string fields of every array item, in order. A non-string reads as "".
std::vector<std::string> stringsOf(const nlohmann::json* items, std::string_view key) {
    std::vector<std::string> out;
    if (items == nullptr) return out;
    out.reserve(items->size());
    for (const auto& item : *items) out.emplace_back(strField(item, key).value_or(""));
    return out;
}

bool allUnique(const std::vector<std::string>& values) {
    return std::unordered_set<std::string>(values.begin(), values.end()).size() == values.size();
}

void addCustomIssue(const RefinementContext& ctx, std::vector<PathSegment> path, std::string message) {
    RawIssue issue;
    issue.code = "custom";
    issue.path = std::move(path);
    issue.message = std::move(message);
    ctx.addIssue(std::move(issue));
}

PathSegment at(std::size_t index) { return static_cast<std::int64_t>(index); }

// True when `text` holds an ECMAScript line terminator, which `.` does not match.
bool hasLineTerminator(std::string_view text) noexcept {
    return text.find('\n') != std::string_view::npos || text.find('\r') != std::string_view::npos ||
           text.find("\xE2\x80\xA8") != std::string_view::npos || text.find("\xE2\x80\xA9") != std::string_view::npos;
}

} // namespace

// --- common.ts ---

bool hasAnyField(const JsValue& value) {
    return value.has_value() && value->is_object() && !value->empty();
}

bool someFieldSet(const std::vector<std::string>& keys, const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    for (const auto& key : keys) {
        if (value->contains(key)) return true;
    }
    return false;
}

// --- timeline.ts ---

void expressionCurveRange(double min, double max, const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_array()) return;
    for (std::size_t i = 0; i < value->size(); ++i) {
        const auto& pt = (*value)[i];
        const auto val = numField(pt, "value");
        if (val.has_value() && (*val < min || *val > max)) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {static_cast<std::int64_t>(i), std::string("value")};
            issue.message = "value must be within " + formatNum(min) + ".." + formatNum(max) + ".";
            ctx.addIssue(std::move(issue));
        }
    }
}

void noteExpressionTicks(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const auto* expr = fieldPtr(*value, "expression");
    if (!expr || !expr->is_object()) return;
    const double durationTick = numField(*value, "durationTick").value_or(0.0);
    for (const auto& [name, points] : expr->items()) {
        if (!points.is_array()) continue;
        std::optional<double> prevTick;
        for (std::size_t i = 0; i < points.size(); ++i) {
            const auto& pt = points[i];
            if (!pt.is_object()) continue;
            const auto tick = numField(pt, "tick");
            if (!tick.has_value()) continue;
            if (*tick > durationTick) {
                RawIssue issue;
                issue.code = "custom";
                issue.path = {std::string("expression"), name, static_cast<std::int64_t>(i), std::string("tick")};
                issue.message = "tick must be <= the note's durationTick (" + formatNum(durationTick) + ").";
                ctx.addIssue(std::move(issue));
            }
            if (prevTick.value_or(*tick) > *tick) {
                RawIssue issue;
                issue.code = "custom";
                issue.path = {std::string("expression"), name, static_cast<std::int64_t>(i), std::string("tick")};
                issue.message = "points must be sorted by non-decreasing tick.";
                ctx.addIssue(std::move(issue));
            }
            prevTick = tick;
        }
    }
}

void controllerLaneShape(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const auto kind = strField(*value, "kind").value_or("");
    const bool hasCc = value->contains("cc");
    const bool hasPitch = value->contains("pitch");
    if (kind == "cc" && !hasCc) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("cc")};
        issue.message = "cc is required for a cc lane.";
        ctx.addIssue(std::move(issue));
    }
    if (kind != "cc" && hasCc) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("cc")};
        issue.message = "cc is only allowed on a cc lane.";
        ctx.addIssue(std::move(issue));
    }
    if (kind == "polyPressure" && !hasPitch) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("pitch")};
        issue.message = "pitch is required for a polyPressure lane.";
        ctx.addIssue(std::move(issue));
    }
    if (kind != "polyPressure" && hasPitch) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("pitch")};
        issue.message = "pitch is only allowed on a polyPressure lane.";
        ctx.addIssue(std::move(issue));
    }

    const double minVal = (kind == "pitchBend") ? -8192.0 : 0.0;
    const double maxVal = (kind == "pitchBend") ? 8191.0 : 127.0;
    const auto* points = fieldPtr(*value, "points");
    if (!points || !points->is_array()) return;

    std::unordered_set<std::string> ids;
    std::optional<double> prevTick;
    for (std::size_t i = 0; i < points->size(); ++i) {
        const auto& pt = (*points)[i];
        const auto ptVal = numField(pt, "value");
        const auto ptTick = numField(pt, "tick");
        const auto ptId = strField(pt, "id");
        if (ptVal.has_value() && (*ptVal < minVal || *ptVal > maxVal)) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {std::string("points"), static_cast<std::int64_t>(i), std::string("value")};
            issue.message = "value must be within " + formatNum(minVal) + ".." + formatNum(maxVal) + ".";
            ctx.addIssue(std::move(issue));
        }
        if (prevTick.has_value() && ptTick.has_value() && *ptTick < *prevTick) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {std::string("points"), static_cast<std::int64_t>(i), std::string("tick")};
            issue.message = "points must be sorted by non-decreasing tick.";
            ctx.addIssue(std::move(issue));
        }
        if (ptId.has_value()) {
            const std::string idStr(*ptId);
            if (!ids.insert(idStr).second) {
                RawIssue issue;
                issue.code = "custom";
                issue.path = {std::string("points"), static_cast<std::int64_t>(i), std::string("id")};
                issue.message = "duplicate point id \"" + idStr + "\".";
                ctx.addIssue(std::move(issue));
            }
        }
        if (ptTick.has_value()) prevTick = ptTick;
    }
}

void uniqueControllerLanes(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_array()) return;
    std::unordered_set<std::string> seen;
    std::unordered_set<std::string> ids;
    for (std::size_t i = 0; i < value->size(); ++i) {
        const auto& lane = (*value)[i];
        const std::string id(strField(lane, "id").value_or(""));
        if (!ids.insert(id).second) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {static_cast<std::int64_t>(i), std::string("id")};
            issue.message = "duplicate lane id \"" + id + "\".";
            ctx.addIssue(std::move(issue));
        }
        const std::string kind(strField(lane, "kind").value_or(""));
        const auto cc = numField(lane, "cc");
        const auto pitch = numField(lane, "pitch");
        const auto channel = numField(lane, "channel");
        const std::string key = kind + "|" + (cc.has_value() ? formatNum(*cc) : "") + "|" +
                                (pitch.has_value() ? formatNum(*pitch) : "") + "|" +
                                formatNum(channel.value_or(0.0));
        if (!seen.insert(key).second) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {static_cast<std::int64_t>(i)};
            issue.message = "two lanes share the same (kind, cc, pitch, channel).";
            ctx.addIssue(std::move(issue));
        }
    }
}

bool zoneKeyOrder(const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    const auto lo = numField(*value, "lowNote");
    const auto hi = numField(*value, "highNote");
    return lo.has_value() && hi.has_value() && *lo <= *hi;
}

bool zoneVelocityOrder(const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    const double lo = numField(*value, "lowVelocity").value_or(0.0);
    const double hi = numField(*value, "highVelocity").value_or(127.0);
    return lo <= hi;
}

bool zoneLoopOrder(const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    const double lo = numField(*value, "loopStart").value_or(0.0);
    const double hi = numField(*value, "loopEnd").value_or(1.0);
    return lo <= hi;
}

bool zoneHasSource(const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    const auto assetId = strField(*value, "assetId");
    const auto mediaPath = strField(*value, "mediaPath");
    return (assetId.has_value() && !assetId->empty()) || (mediaPath.has_value() && !mediaPath->empty());
}

bool iterationWithinCycles(const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    const auto iter = numField(*value, "iteration");
    const auto cycles = numField(*value, "cycles");
    return iter.has_value() && cycles.has_value() && *iter <= *cycles;
}

void stepRowShape(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const auto* steps = fieldPtr(*value, "steps");
    const auto* subrows = fieldPtr(*value, "subrows");
    const double lengthSteps = numField(*value, "lengthSteps").value_or(0.0);
    const double loopStart = numField(*value, "loopStart").value_or(0.0);
    const double loopEnd = numField(*value, "loopEnd").value_or(0.0);
    const std::size_t stepsLen = (steps && steps->is_array()) ? steps->size() : 0;

    if (static_cast<double>(stepsLen) != lengthSteps) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("steps")};
        issue.message =
            "steps length (" + std::to_string(stepsLen) + ") must equal lengthSteps (" + formatNum(lengthSteps) + ").";
        ctx.addIssue(std::move(issue));
    }
    if (loopStart >= loopEnd || loopEnd > lengthSteps) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("loopEnd")};
        issue.message = "loop range [" + formatNum(loopStart) + ", " + formatNum(loopEnd) + ") is outside 0.." +
                        formatNum(lengthSteps) + ".";
        ctx.addIssue(std::move(issue));
    }
    if (subrows && subrows->is_array()) {
        std::unordered_set<std::string> seen;
        bool dup = false;
        for (const auto& item : *subrows) {
            const std::string s = item.is_string() ? item.get_ref<const std::string&>() : item.dump();
            if (!seen.insert(s).second) {
                dup = true;
                break;
            }
        }
        if (dup) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {std::string("subrows")};
            issue.message = "Two subrows of one row cannot share a mode.";
            ctx.addIssue(std::move(issue));
        }
    }
}

bool notOneOf(const std::vector<std::string>& values, const JsValue& value) {
    if (!value.has_value() || !value->is_string()) return true;
    const auto& s = value->get_ref<const std::string&>();
    for (const auto& item : values) {
        if (item == s) return false;
    }
    return true;
}

std::string declaredTypeMessage(std::string_view noun, const RawIssue& issue) {
    std::string inputStr = "undefined";
    if (issue.input.has_value()) {
        if (issue.input->is_string()) {
            inputStr = issue.input->get_ref<const std::string&>();
        } else if (issue.input->is_null()) {
            inputStr = "null";
        } else if (issue.input->is_boolean()) {
            inputStr = issue.input->get<bool>() ? "true" : "false";
        } else if (issue.input->is_number()) {
            inputStr = formatNum(issue.input->get<double>());
        } else {
            inputStr = issue.input->dump();
        }
    }
    return "\"" + inputStr + "\" is " + std::string(noun) + " type this build declares; it must match that type's own fields.";
}

bool stabilizeSamples(const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    const auto rangeStart = numField(*value, "rangeStartMs");
    const auto rangeEnd = numField(*value, "rangeEndMs");
    const auto trackedFrames = numField(*value, "trackedFrames");
    const auto* samples = fieldPtr(*value, "samples");
    if (!rangeStart || !rangeEnd || !trackedFrames || !samples || !samples->is_array()) return false;
    if (*rangeEnd < *rangeStart || *trackedFrames >= static_cast<double>(samples->size())) return false;
    std::optional<double> prev;
    for (std::size_t i = 0; i < samples->size(); ++i) {
        const auto t = numField((*samples)[i], "timeMs");
        if (!t.has_value()) return false;
        if (i == 0) {
            if (!(*t <= *rangeStart + 1e-6)) return false;
        } else {
            if (!prev.has_value() || !(*t > *prev)) return false;
        }
        prev = t;
    }
    return true;
}

bool deflickerSamples(const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    const auto rangeStart = numField(*value, "rangeStartMs");
    const auto rangeEnd = numField(*value, "rangeEndMs");
    const auto maxCorrection = numField(*value, "maxCorrection");
    const auto* samples = fieldPtr(*value, "samples");
    if (!rangeStart || !rangeEnd || !maxCorrection || !samples || !samples->is_array()) return false;
    if (*rangeEnd < *rangeStart) return false;
    std::optional<double> prev;
    for (std::size_t i = 0; i < samples->size(); ++i) {
        const auto t = numField((*samples)[i], "timeMs");
        const auto stops = numField((*samples)[i], "stops");
        if (!t.has_value() || !stops.has_value()) return false;
        if (!(std::abs(*stops) <= *maxCorrection + 1e-6)) return false;
        if (i == 0) {
            if (!(*t <= *rangeStart + 1e-6)) return false;
        } else {
            if (!prev.has_value() || !(*t > *prev)) return false;
        }
        prev = t;
    }
    return true;
}

void clipPatternOrNotes(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    if (value->contains("pattern") && value->contains("notes")) {
        const auto name = strField(*value, "name");
        const auto id = strField(*value, "id").value_or("");
        const std::string label = (name.has_value() && !name->empty()) ? std::string(*name) : std::string(id);
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("notes")};
        issue.message = "Clip \"" + label + "\" (" + std::string(id) + ") cannot hold both `pattern` and stored `notes`.";
        ctx.addIssue(std::move(issue));
    }
}

// --- production.ts ---

bool nonBlankValue(const JsValue& value) {
    if (!value.has_value() || !value->is_string()) return false;
    return !detail::trimJsString(value->get_ref<const std::string&>()).empty();
}

void protectedInputSource(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const auto kind = strField(*value, "kind").value_or("");
    const bool assetKind = (kind == "product" || kind == "logo" || kind == "source_asset");
    if (assetKind && !value->contains("asset_id")) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("asset_id")};
        issue.message = std::string(kind) + " protected inputs need asset_id.";
        ctx.addIssue(std::move(issue));
    }
    if (!assetKind && !value->contains("value")) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("value")};
        issue.message = std::string(kind) + " protected inputs need an exact value.";
        ctx.addIssue(std::move(issue));
    }
}

void speechBindingSource(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const bool hasLine = value->contains("script_line_id");
    const bool hasText = value->contains("text");
    const bool hasAudio = value->contains("audio_asset_id");
    if (hasLine && hasText) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("text")};
        issue.message = "Linked speech text is owned by the Script line.";
        ctx.addIssue(std::move(issue));
    }
    if (!hasLine && !hasText && !hasAudio) {
        RawIssue issue;
        issue.code = "custom";
        issue.message = "Speech binding needs script_line_id, text, or audio_asset_id.";
        ctx.addIssue(std::move(issue));
    }
}

void productionRequirementShape(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    if (const auto* inputs = fieldPtr(*value, "protected_inputs"); inputs && inputs->is_array()) {
        std::unordered_set<std::string> ids;
        bool dup = false;
        for (const auto& item : *inputs) {
            const std::string id(strField(item, "id").value_or(""));
            if (!ids.insert(id).second) {
                dup = true;
                break;
            }
        }
        if (dup) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {std::string("protected_inputs")};
            issue.message = "Protected input ids must be unique.";
            ctx.addIssue(std::move(issue));
        }
    }
    const auto mode = strField(*value, "speech_mode").value_or("");
    const bool hasBinding = value->contains("speech_binding");
    if (mode == "none" && hasBinding) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("speech_binding")};
        issue.message = "speech_binding is only valid when speech_mode is enabled.";
        ctx.addIssue(std::move(issue));
    }
    if (mode != "none" && !hasBinding) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("speech_binding")};
        issue.message = "Speech modes other than none need speech_binding.";
        ctx.addIssue(std::move(issue));
    }
}

bool positiveWindow(const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    const auto s = numField(*value, "startMs");
    const auto e = numField(*value, "endMs");
    return s.has_value() && e.has_value() && *e > *s;
}

bool positiveSourceWindow(const JsValue& value) {
    if (!value.has_value() || !value->is_object()) return false;
    const auto s = numField(*value, "sourceStartMs");
    const auto e = numField(*value, "sourceEndMs");
    return s.has_value() && e.has_value() && *e > *s;
}

void candidateResultFits(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const double sourceDuration = numField(*value, "sourceDurationMs").value_or(0.0);
    const auto* window = fieldPtr(*value, "playableWindow");
    if (!window || !window->is_object()) return;
    const double winStart = numField(*window, "startMs").value_or(0.0);
    const double winEnd = numField(*window, "endMs").value_or(0.0);
    if (winEnd > sourceDuration) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("playableWindow")};
        issue.message = "The playable window exceeds the source duration.";
        ctx.addIssue(std::move(issue));
    }
    if (const auto* audio = fieldPtr(*value, "audio"); audio && audio->is_object()) {
        const double duration = winEnd - winStart;
        const double audioDur = numField(*audio, "durationMs").value_or(0.0);
        if (audioDur > duration) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {std::string("audio"), std::string("durationMs")};
            issue.message = "Speech must fit without truncation.";
            ctx.addIssue(std::move(issue));
        }
        if (const auto* words = fieldPtr(*audio, "words"); words && words->is_array()) {
            for (std::size_t i = 0; i < words->size(); ++i) {
                const auto ws = numField((*words)[i], "startMs").value_or(0.0);
                const auto we = numField((*words)[i], "endMs").value_or(0.0);
                if (ws < 0.0 || we < ws || we > audioDur) {
                    RawIssue issue;
                    issue.code = "custom";
                    issue.path = {std::string("audio"), std::string("words"), static_cast<std::int64_t>(i)};
                    issue.message = "Word timing must lie within the authoritative audio.";
                    ctx.addIssue(std::move(issue));
                }
            }
        }
    }
}

void snapshotDurations(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const auto reqDur = numField(*value, "requestedDurationMs");
    if (const auto* window = fieldPtr(*value, "playableWindow"); window && window->is_object() && reqDur.has_value()) {
        const double winStart = numField(*window, "startMs").value_or(0.0);
        const double winEnd = numField(*window, "endMs").value_or(0.0);
        if (winEnd - winStart != *reqDur) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {std::string("playableWindow")};
            issue.message = "The playable window must cover the requested duration without stretching.";
            ctx.addIssue(std::move(issue));
        }
    }
    if (const auto* speech = fieldPtr(*value, "speech"); speech && speech->is_object() && reqDur.has_value()) {
        const auto speechDur = numField(*speech, "durationMs");
        if (speechDur.has_value() && *speechDur > *reqDur) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {std::string("speech"), std::string("durationMs")};
            issue.message = "Speech must fit before dependent video dispatch.";
            ctx.addIssue(std::move(issue));
        }
    }
}

// --- storyboards.ts ---

void shotGraphicsElements(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const auto* elements = fieldPtr(*value, "elements");
    if (!elements || !elements->is_array()) return;
    std::unordered_set<std::string> ids;
    bool badIds = false;
    for (const auto& el : *elements) {
        const std::string id(strField(el, "id").value_or(""));
        if (detail::trimJsString(id).empty() || !ids.insert(id).second) {
            badIds = true;
        }
    }
    if (badIds) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("elements")};
        issue.message = "Graphics element ids must be non-empty and unique within a shot.";
        ctx.addIssue(std::move(issue));
    }
    for (std::size_t i = 0; i < elements->size(); ++i) {
        const auto& el = (*elements)[i];
        const auto kind = strField(el, "kind").value_or("");
        if (kind == "text" && !el.contains("text")) {
            RawIssue issue;
            issue.code = "custom";
            issue.path = {std::string("elements"), static_cast<std::int64_t>(i), std::string("text")};
            issue.message = "Text graphics need exact text.";
            ctx.addIssue(std::move(issue));
        }
        if (kind == "asset") {
            const auto assetId = strField(el, "asset_id");
            const auto entityId = strField(el, "entity_id");
            const auto protId = strField(el, "protected_input_id");
            const bool hasAny = (assetId && !assetId->empty()) || (entityId && !entityId->empty()) ||
                                (protId && !protId->empty());
            if (!hasAny) {
                RawIssue issue;
                issue.code = "custom";
                issue.path = {std::string("elements"), static_cast<std::int64_t>(i)};
                issue.message = "Asset graphics need asset_id or entity_id.";
                ctx.addIssue(std::move(issue));
            }
        }
    }
}

JsValue cameraFromSentence(const JsValue& value) {
    if (!value.has_value() || !value->is_string()) return value;
    const std::string text = detail::trimJsString(value->get_ref<const std::string&>());
    if (text.empty()) return std::nullopt;
    return JsValue(nlohmann::json{{"movement", text}});
}

void screenplayReferences(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    std::unordered_set<std::string> shotIds;
    if (const auto* shots = fieldPtr(*value, "shots"); shots && shots->is_array()) {
        for (const auto& shot : *shots) {
            shotIds.emplace(strField(shot, "id").value_or(""));
        }
    }
    if (const auto* md = fieldPtr(*value, "motion_design"); md && md->is_object()) {
        if (const auto* transitions = fieldPtr(*md, "transitions"); transitions && transitions->is_array()) {
            for (std::size_t i = 0; i < transitions->size(); ++i) {
                const std::string fromId(strField((*transitions)[i], "from_shot_id").value_or(""));
                const std::string toId(strField((*transitions)[i], "to_shot_id").value_or(""));
                if (!shotIds.contains(fromId) || !shotIds.contains(toId)) {
                    RawIssue issue;
                    issue.code = "custom";
                    issue.path = {std::string("motion_design"), std::string("transitions"), static_cast<std::int64_t>(i)};
                    issue.message = "Transition references a shot that is not in this screenplay.";
                    ctx.addIssue(std::move(issue));
                }
            }
        }
    }
    std::unordered_set<std::string> actIds;
    std::size_t actCount = 0;
    if (const auto* acts = fieldPtr(*value, "acts"); acts && acts->is_array()) {
        actCount = acts->size();
        for (const auto& act : *acts) {
            actIds.emplace(strField(act, "id").value_or(""));
        }
    }
    if (actIds.size() != actCount) {
        RawIssue issue;
        issue.code = "custom";
        issue.path = {std::string("acts")};
        issue.message = "Act ids must be unique.";
        ctx.addIssue(std::move(issue));
    }
    if (const auto* scenes = fieldPtr(*value, "scenes"); scenes && scenes->is_array()) {
        for (std::size_t i = 0; i < scenes->size(); ++i) {
            const auto actId = strField((*scenes)[i], "act_id");
            if (actId.has_value() && !actIds.contains(std::string(*actId))) {
                RawIssue issue;
                issue.code = "custom";
                issue.path = {std::string("scenes"), static_cast<std::int64_t>(i), std::string("act_id")};
                issue.message = "Scene references an act that is not in this screenplay.";
                ctx.addIssue(std::move(issue));
            }
        }
    }
    if (const auto* md = fieldPtr(*value, "motion_design"); md && md->is_object()) {
        if (const auto* conts = fieldPtr(*md, "continuities"); conts && conts->is_array()) {
            for (std::size_t i = 0; i < conts->size(); ++i) {
                const auto& c = (*conts)[i];
                const std::string cid(strField(c, "id").value_or(""));
                bool missingShot = false;
                if (const auto* sids = fieldPtr(c, "shot_ids"); sids && sids->is_array()) {
                    for (const auto& sid : *sids) {
                        if (!sid.is_string() || !shotIds.contains(sid.get_ref<const std::string&>())) {
                            missingShot = true;
                            break;
                        }
                    }
                }
                if (detail::trimJsString(cid).empty() || missingShot) {
                    RawIssue issue;
                    issue.code = "custom";
                    issue.path = {std::string("motion_design"), std::string("continuities"), static_cast<std::int64_t>(i)};
                    issue.message = "Continuity needs a non-empty id and only existing shot ids.";
                    ctx.addIssue(std::move(issue));
                }
            }
        }
    }
}

// --- js-scripts.ts ---

std::optional<std::string> unrecognizedTestFieldsMessage(const RawIssue& issue) {
    if (issue.code != "unrecognized_keys") return std::nullopt;
    std::string joined;
    if (issue.keys.has_value()) {
        for (std::size_t i = 0; i < issue.keys->size(); ++i) {
            if (i > 0) joined += ", ";
            joined += (*issue.keys)[i];
        }
    }
    return "Unrecognized test field(s): " + joined +
           ". Use expect for final outputs and expectedStreamed for ordered emitted values.";
}

// --- applications.ts ---

void recipeManifestReferences(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const auto& manifest = *value;
    const auto* inputs = arrayField(manifest, "inputs");
    const auto inputIds = stringsOf(inputs, "id");
    if (!allUnique(inputIds)) addCustomIssue(ctx, {std::string("inputs")}, "Recipe input ids must be unique.");
    if (!allUnique(stringsOf(arrayField(manifest, "operations"), "id"))) {
        addCustomIssue(ctx, {std::string("operations")}, "Recipe operation ids must be unique.");
    }
    if (!allUnique(stringsOf(arrayField(manifest, "outputs"), "id"))) {
        addCustomIssue(ctx, {std::string("outputs")}, "Recipe output ids must be unique.");
    }
    const auto* preservation = arrayField(manifest, "preservationRules");
    if (!allUnique(stringsOf(preservation, "inputId"))) {
        addCustomIssue(ctx, {std::string("preservationRules")}, "Recipe preservation inputs must be unique.");
    }
    const std::unordered_set<std::string> knownInputs(inputIds.begin(), inputIds.end());
    if (inputs != nullptr) {
        for (std::size_t i = 0; i < inputs->size(); ++i) {
            const auto& input = (*inputs)[i];
            const auto* choices = arrayField(input, "choices");
            if (choices == nullptr) continue;
            if (strField(input, "kind") != std::optional<std::string_view>("text") || !allUnique(stringsOf(choices, "value"))) {
                addCustomIssue(ctx, {std::string("inputs"), at(i), std::string("choices")},
                               "Choices require a text input and unique values.");
            }
        }
    }
    const nlohmann::json* shots = nullptr;
    if (const auto* strategy = fieldPtr(manifest, "creativeStrategy"); strategy != nullptr) {
        shots = arrayField(*strategy, "shots");
    }
    if (!allUnique(stringsOf(shots, "id"))) {
        addCustomIssue(ctx, {std::string("creativeStrategy"), std::string("shots")}, "Recipe shot ids must be unique.");
    }
    if (shots != nullptr) {
        for (std::size_t i = 0; i < shots->size(); ++i) {
            const auto* elements = arrayField((*shots)[i], "elements");
            if (!allUnique(stringsOf(elements, "id"))) {
                addCustomIssue(ctx, {std::string("creativeStrategy"), std::string("shots"), at(i), std::string("elements")},
                               "Graphic element ids must be unique in a shot.");
            }
            if (elements == nullptr) continue;
            for (std::size_t j = 0; j < elements->size(); ++j) {
                const auto& element = (*elements)[j];
                const std::vector<PathSegment> base = {std::string("creativeStrategy"), std::string("shots"), at(i),
                                                       std::string("elements"), at(j)};
                const auto kind = strField(element, "kind");
                const auto* inputId = fieldPtr(element, "inputId");
                if (inputId == nullptr) {
                    const auto* style = fieldPtr(element, "style");
                    const bool styled = style != nullptr && (truthy(fieldPtr(*style, "fill")) || truthy(fieldPtr(*style, "stroke")));
                    if (kind != std::optional<std::string_view>("shape") || !styled) {
                        auto path = base;
                        path.emplace_back(std::string("inputId"));
                        addCustomIssue(ctx, std::move(path), "Only a shape with a fill or stroke style may have no source input.");
                    }
                    continue;
                }
                if (!inputId->is_string() || !knownInputs.contains(inputId->get_ref<const std::string&>())) {
                    auto path = base;
                    path.emplace_back(std::string("inputId"));
                    addCustomIssue(ctx, std::move(path), "Graphic source must reference a Recipe input.");
                }
                if (truthy(fieldPtr(element, "fallback")) && kind != std::optional<std::string_view>("asset")) {
                    auto path = base;
                    path.emplace_back(std::string("fallback"));
                    addCustomIssue(ctx, std::move(path), "Only an asset element can fall back to a generated image.");
                }
            }
        }
    }
    if (preservation != nullptr) {
        for (std::size_t i = 0; i < preservation->size(); ++i) {
            const auto inputId = strField((*preservation)[i], "inputId");
            if (!inputId.has_value() || !knownInputs.contains(std::string(*inputId))) {
                addCustomIssue(ctx, {std::string("preservationRules"), at(i), std::string("inputId")},
                               "Preservation rule must reference a declared Recipe input.");
            }
        }
    }
}

namespace {

// True when `pred` holds for some value of the `mappings` object.
template <typename Pred>
bool anyMapping(const nlohmann::json* mappings, Pred pred) {
    if (mappings == nullptr || !mappings->is_object()) return false;
    for (const auto& [key, mapping] : mappings->items()) {
        (void)key;
        if (pred(mapping)) return true;
    }
    return false;
}

// The canonical `op:<operation>/out:<output>` binding, split as the TypeScript regex does.
std::optional<std::pair<std::string, std::string>> splitOperationBinding(std::string_view binding) {
    constexpr std::string_view kPrefix = "op:";
    if (!binding.starts_with(kPrefix)) return std::nullopt;
    const std::string_view rest = binding.substr(kPrefix.size());
    const auto slash = rest.find('/');
    if (slash == std::string_view::npos || slash == 0) return std::nullopt;
    const std::string_view tail = rest.substr(slash);
    constexpr std::string_view kOut = "/out:";
    if (!tail.starts_with(kOut)) return std::nullopt;
    const std::string_view output = tail.substr(kOut.size());
    if (output.empty() || hasLineTerminator(output)) return std::nullopt;
    return std::make_pair(std::string(rest.substr(0, slash)), std::string(output));
}

} // namespace

void applicationRecipeReferences(const JsValue& value, const RefinementContext& ctx) {
    if (!value.has_value() || !value->is_object()) return;
    const auto& document = *value;
    const auto* recipe = fieldPtr(document, "recipe");
    if (!truthy(recipe)) return;
    if (const auto version = numField(document, "schemaVersion"); version.has_value() && *version < 5) {
        addCustomIssue(ctx, {std::string("schemaVersion")}, "Recipe Applications require schemaVersion 5 or newer.");
    }
    const auto* operations = arrayField(document, "operations");
    const auto operationIdList = stringsOf(operations, "id");
    const std::unordered_set<std::string> operationIds(operationIdList.begin(), operationIdList.end());
    const auto* recipeOperations = arrayField(*recipe, "operations");
    const auto bindingIds = stringsOf(recipeOperations, "bindingId");
    for (std::size_t i = 0; i < bindingIds.size(); ++i) {
        if (!operationIds.contains(bindingIds[i])) {
            addCustomIssue(ctx, {std::string("recipe"), std::string("operations"), at(i), std::string("bindingId")},
                           "Recipe operation must reference an Application operation.");
        }
    }
    const auto* variables = arrayField(document, "variables");
    const auto variableIdList = stringsOf(variables, "id");
    const std::unordered_set<std::string> variableIds(variableIdList.begin(), variableIdList.end());
    if (variableIds.size() != variableIdList.size()) {
        addCustomIssue(ctx, {std::string("variables")}, "Recipe Application variable IDs must be unique.");
    }
    if (operationIds.size() != operationIdList.size()) {
        addCustomIssue(ctx, {std::string("operations")}, "Recipe Application operation IDs must be unique.");
    }
    const std::unordered_set<std::string> boundIds(bindingIds.begin(), bindingIds.end());
    std::vector<const nlohmann::json*> recipeBindings;
    for (std::size_t i = 0; i < operationIdList.size(); ++i) {
        if (boundIds.contains(operationIdList[i])) recipeBindings.push_back(&(*operations)[i]);
    }
    const auto readsVariable = [](const nlohmann::json& mapping, const std::string& id) {
        return strField(mapping, "from") == std::optional<std::string_view>("variable") &&
               strField(mapping, "variableId") == std::optional<std::string_view>(id);
    };
    if (const auto* inputs = arrayField(*recipe, "inputs"); inputs != nullptr) {
        for (std::size_t i = 0; i < inputs->size(); ++i) {
            const auto& input = (*inputs)[i];
            const std::string id(strField(input, "id").value_or(""));
            const std::string kind(strField(input, "kind").value_or(""));
            std::optional<std::string> actualType;
            if (variables != nullptr) {
                for (std::size_t k = 0; k < variables->size(); ++k) {
                    if (variableIdList[k] != id) continue;
                    if (const auto* type = fieldPtr((*variables)[k], "type"); type != nullptr && type->is_object()) {
                        if (const auto t = strField(*type, "type"); t.has_value()) actualType = std::string(*t);
                    }
                    break;
                }
            }
            const std::string expectedType = (kind == "text" || kind == "color") ? "str"
                                             : kind == "boolean"                  ? "bool"
                                             : kind == "number"                   ? "float"
                                                                                  : kind;
            if (actualType.has_value() && !actualType->empty() && *actualType != expectedType &&
                !(kind == "number" && *actualType == "int")) {
                addCustomIssue(ctx, {std::string("recipe"), std::string("inputs"), at(i)},
                               "Recipe input type is incompatible with its Application variable.");
            }
            if (!variableIds.contains(id)) {
                addCustomIssue(ctx, {std::string("recipe"), std::string("inputs"), at(i), std::string("id")},
                               "Recipe input must reference an Application variable with the same ID.");
            }
            if (truthy(fieldPtr(input, "required"))) {
                bool reached = false;
                for (const auto* operation : recipeBindings) {
                    if (anyMapping(fieldPtr(*operation, "inputs"),
                                   [&](const nlohmann::json& mapping) { return readsVariable(mapping, id); })) {
                        reached = true;
                        break;
                    }
                }
                if (!reached) {
                    addCustomIssue(ctx, {std::string("recipe"), std::string("inputs"), at(i)},
                                   "Required Recipe input must reach an Application operation.");
                }
            }
        }
    }
    const auto missingVariable = [&](const nlohmann::json& mapping, std::string_view field, std::string_view wanted) {
        if (strField(mapping, field) != std::optional<std::string_view>(wanted)) return false;
        return !variableIds.contains(std::string(strField(mapping, "variableId").value_or("")));
    };
    for (const auto* operation : recipeBindings) {
        if (const auto* inputs = fieldPtr(*operation, "inputs"); inputs != nullptr && inputs->is_object()) {
            for (const auto& [key, mapping] : inputs->items()) {
                (void)key;
                if (missingVariable(mapping, "from", "variable")) {
                    addCustomIssue(ctx, {std::string("operations")}, "Recipe operation reads a missing Application variable.");
                }
            }
        }
        if (const auto* outputs = fieldPtr(*operation, "outputs"); outputs != nullptr && outputs->is_object()) {
            for (const auto& [key, mapping] : outputs->items()) {
                (void)key;
                if (missingVariable(mapping, "to", "variable")) {
                    addCustomIssue(ctx, {std::string("operations")}, "Recipe operation writes a missing Application variable.");
                }
            }
        }
    }
    if (const auto* outputs = arrayField(*recipe, "outputs"); outputs != nullptr) {
        for (std::size_t i = 0; i < outputs->size(); ++i) {
            const auto& output = (*outputs)[i];
            const auto explicitBinding = strField(output, "binding");
            const std::string binding = explicitBinding.has_value()
                                            ? std::string(*explicitBinding)
                                            : "var:" + std::string(strField(output, "id").value_or(""));
            if (binding.starts_with("var:") && variableIds.contains(binding.substr(4))) continue;
            if (const auto split = splitOperationBinding(binding); split.has_value() && operations != nullptr) {
                bool readable = false;
                for (const auto& operation : *operations) {
                    if (strField(operation, "id") != std::optional<std::string_view>(split->first)) continue;
                    const auto* opOutputs = fieldPtr(operation, "outputs");
                    if (opOutputs != nullptr && opOutputs->is_object() && opOutputs->contains(split->second)) {
                        readable = true;
                        break;
                    }
                }
                if (readable) continue;
            }
            addCustomIssue(ctx, {std::string("recipe"), std::string("outputs"), at(i)},
                           "Recipe output must resolve to a readable Application binding.");
        }
    }
}

} // namespace nodetool::protocol::rules
