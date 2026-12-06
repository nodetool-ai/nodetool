#include <nodetool/protocol/rules.h>

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_set>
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

} // namespace nodetool::protocol::rules
